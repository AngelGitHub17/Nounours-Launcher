//! Jouer sur un serveur Minecraft en un clic (ex. NSDKPlus) :
//! le serveur est ajouté en tête de la liste « Multijoueur » (servers.dat),
//! le pack de ressources installé est activé (options.txt), puis Minecraft est ouvert.
//! On ne touche qu'à ces deux fichiers, avec une copie de sécurité de servers.dat.

use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::process::Command;

type R<T> = Result<T, String>;

/// Dossier .minecraft (Java Edition, emplacement par défaut)
pub fn minecraft_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(".minecraft"));
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/minecraft"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".minecraft"));
    base
}

// ---------- NBT minimal (servers.dat n'est pas compressé) ----------

#[derive(Clone, Debug, PartialEq)]
pub enum Tag {
    Byte(i8),
    Short(i16),
    Int(i32),
    Long(i64),
    Float(f32),
    Double(f64),
    ByteArray(Vec<i8>),
    Str(String),
    List(u8, Vec<Tag>),
    Compound(Vec<(String, Tag)>),
    IntArray(Vec<i32>),
    LongArray(Vec<i64>),
}

impl Tag {
    fn id(&self) -> u8 {
        match self {
            Tag::Byte(_) => 1, Tag::Short(_) => 2, Tag::Int(_) => 3, Tag::Long(_) => 4, Tag::Float(_) => 5,
            Tag::Double(_) => 6, Tag::ByteArray(_) => 7, Tag::Str(_) => 8, Tag::List(..) => 9,
            Tag::Compound(_) => 10, Tag::IntArray(_) => 11, Tag::LongArray(_) => 12,
        }
    }
    fn get(&self, key: &str) -> Option<&Tag> {
        match self { Tag::Compound(v) => v.iter().find(|(k, _)| k == key).map(|(_, t)| t), _ => None }
    }
}

fn rd<const N: usize>(c: &mut Cursor<&[u8]>) -> R<[u8; N]> {
    let mut b = [0u8; N];
    c.read_exact(&mut b).map_err(|_| "servers.dat illisible (fichier tronqué)".to_string())?;
    Ok(b)
}

fn read_str(c: &mut Cursor<&[u8]>) -> R<String> {
    let n = u16::from_be_bytes(rd::<2>(c)?) as usize;
    let mut b = vec![0u8; n];
    c.read_exact(&mut b).map_err(|_| "servers.dat illisible".to_string())?;
    Ok(String::from_utf8_lossy(&b).into_owned())
}

fn read_payload(c: &mut Cursor<&[u8]>, id: u8, depth: u32) -> R<Tag> {
    if depth > 64 { return Err("servers.dat trop imbriqué".into()); }
    let len = |c: &mut Cursor<&[u8]>| -> R<usize> {
        let n = i32::from_be_bytes(rd::<4>(c)?);
        if !(0..=1 << 24).contains(&n) { return Err("servers.dat illisible (taille)".into()); }
        Ok(n as usize)
    };
    Ok(match id {
        1 => Tag::Byte(i8::from_be_bytes(rd::<1>(c)?)),
        2 => Tag::Short(i16::from_be_bytes(rd::<2>(c)?)),
        3 => Tag::Int(i32::from_be_bytes(rd::<4>(c)?)),
        4 => Tag::Long(i64::from_be_bytes(rd::<8>(c)?)),
        5 => Tag::Float(f32::from_be_bytes(rd::<4>(c)?)),
        6 => Tag::Double(f64::from_be_bytes(rd::<8>(c)?)),
        7 => { let n = len(c)?; Tag::ByteArray((0..n).map(|_| rd::<1>(c).map(|b| b[0] as i8)).collect::<R<_>>()?) }
        8 => Tag::Str(read_str(c)?),
        9 => {
            let item = rd::<1>(c)?[0];
            let n = len(c)?;
            Tag::List(item, (0..n).map(|_| read_payload(c, item, depth + 1)).collect::<R<_>>()?)
        }
        10 => {
            let mut v = Vec::new();
            loop {
                let t = rd::<1>(c)?[0];
                if t == 0 { break; }
                let name = read_str(c)?;
                v.push((name, read_payload(c, t, depth + 1)?));
            }
            Tag::Compound(v)
        }
        11 => { let n = len(c)?; Tag::IntArray((0..n).map(|_| rd::<4>(c).map(i32::from_be_bytes)).collect::<R<_>>()?) }
        12 => { let n = len(c)?; Tag::LongArray((0..n).map(|_| rd::<8>(c).map(i64::from_be_bytes)).collect::<R<_>>()?) }
        _ => return Err(format!("servers.dat illisible (type {id})")),
    })
}

pub fn nbt_read(bytes: &[u8]) -> R<Tag> {
    let mut c = Cursor::new(bytes);
    if rd::<1>(&mut c)?[0] != 10 { return Err("servers.dat illisible (racine)".into()); }
    let _name = read_str(&mut c)?;
    read_payload(&mut c, 10, 0)
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    out.extend_from_slice(&(b.len().min(u16::MAX as usize) as u16).to_be_bytes());
    out.extend_from_slice(&b[..b.len().min(u16::MAX as usize)]);
}

fn write_payload(out: &mut Vec<u8>, t: &Tag) {
    match t {
        Tag::Byte(v) => out.push(*v as u8),
        Tag::Short(v) => out.extend_from_slice(&v.to_be_bytes()),
        Tag::Int(v) => out.extend_from_slice(&v.to_be_bytes()),
        Tag::Long(v) => out.extend_from_slice(&v.to_be_bytes()),
        Tag::Float(v) => out.extend_from_slice(&v.to_be_bytes()),
        Tag::Double(v) => out.extend_from_slice(&v.to_be_bytes()),
        Tag::ByteArray(v) => { out.extend_from_slice(&(v.len() as i32).to_be_bytes()); out.extend(v.iter().map(|b| *b as u8)); }
        Tag::Str(s) => write_str(out, s),
        Tag::List(item, v) => {
            out.push(if v.is_empty() { *item } else { v[0].id() });
            out.extend_from_slice(&(v.len() as i32).to_be_bytes());
            for x in v { write_payload(out, x); }
        }
        Tag::Compound(v) => {
            for (k, x) in v { out.push(x.id()); write_str(out, k); write_payload(out, x); }
            out.push(0);
        }
        Tag::IntArray(v) => { out.extend_from_slice(&(v.len() as i32).to_be_bytes()); for x in v { out.extend_from_slice(&x.to_be_bytes()); } }
        Tag::LongArray(v) => { out.extend_from_slice(&(v.len() as i32).to_be_bytes()); for x in v { out.extend_from_slice(&x.to_be_bytes()); } }
    }
}

pub fn nbt_write(root: &Tag) -> Vec<u8> {
    let mut out = vec![10];
    write_str(&mut out, "");
    write_payload(&mut out, root);
    out
}

/// Met le serveur en tête de la liste Multijoueur (remplace une entrée à la même adresse)
pub fn add_server(mc: &Path, name: &str, address: &str) -> R<()> {
    let file = mc.join("servers.dat");
    let mut servers: Vec<Tag> = Vec::new();
    let mut others: Vec<(String, Tag)> = Vec::new();
    if let Ok(bytes) = fs::read(&file) {
        let root = nbt_read(&bytes)?;
        if let Tag::Compound(items) = root {
            for (k, v) in items {
                match (k.as_str(), v) {
                    ("servers", Tag::List(_, list)) => servers = list,
                    (_, v) => others.push((k, v)),
                }
            }
        }
        let _ = fs::copy(&file, mc.join("servers.dat_old")); // comme Minecraft
    }
    let same = |t: &Tag| matches!(t.get("ip"), Some(Tag::Str(ip)) if ip.eq_ignore_ascii_case(address));
    let kept_icon = servers.iter().find(|t| same(t)).and_then(|t| t.get("icon").cloned());
    servers.retain(|t| !same(t));
    let mut entry = vec![
        ("name".to_string(), Tag::Str(name.to_string())),
        ("ip".to_string(), Tag::Str(address.to_string())),
        ("acceptTextures".to_string(), Tag::Byte(1)), // pack du serveur accepté sans question
    ];
    if let Some(icon) = kept_icon { entry.push(("icon".to_string(), icon)); }
    servers.insert(0, Tag::Compound(entry));
    others.insert(0, ("servers".to_string(), Tag::List(10, servers)));
    fs::create_dir_all(mc).map_err(|e| e.to_string())?;
    let tmp = mc.join("servers.dat.nl-tmp");
    fs::write(&tmp, nbt_write(&Tag::Compound(others))).map_err(|e| format!("servers.dat : {e}"))?;
    fs::rename(&tmp, &file).map_err(|e| format!("servers.dat : {e}"))
}

/// Active le pack (en priorité la plus haute) dans options.txt ; retire les autres versions du même pack.
/// Il est aussi marqué « accepté même si fait pour une autre version de Minecraft ».
pub fn enable_pack(mc: &Path, file_name: &str, same_prefix: Option<&str>) -> R<()> {
    let file = mc.join("options.txt");
    let text = fs::read_to_string(&file).unwrap_or_default();
    let wanted = format!("file/{file_name}");
    let old = |p: &String| p == &wanted || same_prefix.is_some_and(|pre| p.starts_with(&format!("file/{pre}")));
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    for (key, default) in [("resourcePacks:", vec!["vanilla".to_string()]), ("incompatibleResourcePacks:", vec![])] {
        let pos = lines.iter().position(|l| l.starts_with(key));
        let mut packs: Vec<String> = pos
            .and_then(|i| serde_json::from_str(&lines[i][key.len()..]).ok())
            .unwrap_or(default);
        packs.retain(|p| !old(p));
        packs.push(wanted.clone()); // le dernier de resourcePacks est prioritaire
        let line = format!("{key}{}", serde_json::to_string(&packs).unwrap_or_default());
        match pos { Some(i) => lines[i] = line, None => lines.push(line) }
    }
    fs::create_dir_all(mc).map_err(|e| e.to_string())?;
    fs::write(&file, lines.join("\n") + "\n").map_err(|e| format!("options.txt : {e}"))
}

/// Ouvre le launcher officiel de Minecraft (ou un launcher connu) ; renvoie son nom
pub fn open_minecraft() -> R<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED: u32 = 0x0000_0008;
        let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| r"C:\Program Files (x86)".into());
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        for exe in [
            r"C:\XboxGames\Minecraft Launcher\Content\Minecraft.exe".to_string(),
            format!(r"{pf86}\Minecraft Launcher\MinecraftLauncher.exe"),
            format!(r"{local}\Programs\PrismLauncher\prismlauncher.exe"),
        ] {
            if Path::new(&exe).exists() {
                Command::new(&exe).creation_flags(DETACHED).spawn().map_err(|e| e.to_string())?;
                return Ok("Minecraft Launcher".into());
            }
        }
        // Version Microsoft Store
        if Command::new("explorer.exe").arg(r"shell:AppsFolder\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft").spawn().is_ok() {
            return Ok("Minecraft Launcher".into());
        }
    }
    #[cfg(target_os = "macos")]
    {
        for app in ["Minecraft", "Prism Launcher"] {
            if Command::new("open").arg("-a").arg(app).status().map(|s| s.success()).unwrap_or(false) {
                return Ok(app.into());
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let tries: [(&str, &[&str]); 4] = [
            ("minecraft-launcher", &[]),
            ("flatpak", &["run", "com.mojang.Minecraft"]),
            ("prismlauncher", &[]),
            ("flatpak", &["run", "org.prismlauncher.PrismLauncher"]),
        ];
        for (bin, args) in tries {
            let found = Command::new("sh").arg("-c").arg(format!("command -v {bin}")).output().map(|o| o.status.success()).unwrap_or(false);
            if !found { continue; }
            if bin == "flatpak" {
                let installed = Command::new("flatpak").args(["info", args[1]]).output().map(|o| o.status.success()).unwrap_or(false);
                if !installed { continue; }
            }
            if Command::new(bin).args(args).spawn().is_ok() { return Ok(bin.into()); }
        }
    }
    Err("Minecraft n'est pas installé (ou introuvable) : installe le launcher officiel sur minecraft.net".into())
}

#[derive(serde::Deserialize)]
pub struct PlayRequest {
    pub server_name: String,
    pub address: String,
    pub pack_file: Option<String>,
    pub pack_prefix: Option<String>,
}

#[derive(serde::Serialize)]
pub struct PlayResult {
    pub launcher: Option<String>,
    pub launch_error: Option<String>,
    pub pack: bool,
}

#[tauri::command]
pub fn play_minecraft(req: PlayRequest) -> R<PlayResult> {
    if req.address.is_empty() || req.address.len() > 120 || req.address.chars().any(|c| c.is_whitespace()) {
        return Err("Adresse de serveur invalide".into());
    }
    let mc = minecraft_dir().ok_or("Dossier de Minecraft introuvable")?;
    add_server(&mc, &req.server_name, &req.address)?;
    let mut pack = false;
    if let Some(f) = req.pack_file.as_deref().filter(|f| !f.contains(['/', '\\']) && mc.join("resourcepacks").join(f).exists()) {
        enable_pack(&mc, f, req.pack_prefix.as_deref().filter(|p| !p.is_empty()))?;
        pack = true;
    }
    let (launcher, launch_error) = match open_minecraft() { Ok(l) => (Some(l), None), Err(e) => (None, Some(e)) };
    Ok(PlayResult { launcher, launch_error, pack })
}

// ---------- Système (NounoursOS : mises à jour par APT) ----------

#[derive(serde::Serialize)]
pub struct SystemInfo {
    pub os_id: String,
    pub os_name: String,
    /// Installé par le gestionnaire de paquets (.deb) : les mises à jour passent par le système
    pub managed: bool,
}

#[tauri::command]
pub fn system_info() -> SystemInfo {
    let mut id = std::env::consts::OS.to_string();
    let mut name = String::new();
    if let Ok(txt) = fs::read_to_string("/etc/os-release") {
        for l in txt.lines() {
            let v = |l: &str| l.split_once('=').map(|(_, v)| v.trim_matches('"').to_string()).unwrap_or_default();
            if l.starts_with("ID=") { id = v(l); }
            if l.starts_with("PRETTY_NAME=") { name = v(l); }
        }
    }
    let managed = cfg!(all(unix, not(target_os = "macos")))
        && std::env::current_exe().map(|p| p.starts_with("/usr/")).unwrap_or(false)
        && std::env::var_os("APPIMAGE").is_none();
    SystemInfo { os_id: id, os_name: name, managed }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn servers_dat_round_trip_and_insert() {
        let dir = std::env::temp_dir().join(format!("nl-mc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // servers.dat existant avec un autre serveur et une icône sur NSDKPlus
        let root = Tag::Compound(vec![("servers".into(), Tag::List(10, vec![
            Tag::Compound(vec![("name".into(), Tag::Str("Hypixel".into())), ("ip".into(), Tag::Str("mc.hypixel.net".into()))]),
            Tag::Compound(vec![("name".into(), Tag::Str("Ancien".into())), ("ip".into(), Tag::Str("play.nsdkplus.fr".into())), ("icon".into(), Tag::Str("iVBOR".into()))]),
        ]))]);
        fs::write(dir.join("servers.dat"), nbt_write(&root)).unwrap();
        add_server(&dir, "NSDKPlus", "play.nsdkplus.fr").unwrap();
        let back = nbt_read(&fs::read(dir.join("servers.dat")).unwrap()).unwrap();
        let Some(Tag::List(_, list)) = back.get("servers") else { panic!() };
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].get("name"), Some(&Tag::Str("NSDKPlus".into())));
        assert_eq!(list[0].get("icon"), Some(&Tag::Str("iVBOR".into())));
        assert_eq!(list[0].get("acceptTextures"), Some(&Tag::Byte(1)));
        assert_eq!(list[1].get("ip"), Some(&Tag::Str("mc.hypixel.net".into())));
        // Sans fichier : il est créé
        fs::remove_file(dir.join("servers.dat")).unwrap();
        add_server(&dir, "NSDKPlus", "play.nsdkplus.fr:25565").unwrap();
        assert!(nbt_read(&fs::read(dir.join("servers.dat")).unwrap()).is_ok());

        // options.txt : l'ancienne version du pack est remplacée, le reste gardé
        fs::write(dir.join("options.txt"), "version:3955\nresourcePacks:[\"vanilla\",\"file/PandorPacksV3.2-1.21.zip\",\"file/Autre.zip\"]\nlang:fr_fr\n").unwrap();
        enable_pack(&dir, "PandorPacksV3.3-1.21.10.zip", Some("PandorPacks")).unwrap();
        let o = fs::read_to_string(dir.join("options.txt")).unwrap();
        assert!(o.contains("resourcePacks:[\"vanilla\",\"file/Autre.zip\",\"file/PandorPacksV3.3-1.21.10.zip\"]"), "{o}");
        assert!(o.contains("lang:fr_fr") && o.contains("incompatibleResourcePacks:[\"file/PandorPacksV3.3-1.21.10.zip\"]"));
        let _ = fs::remove_dir_all(&dir);
    }
}
