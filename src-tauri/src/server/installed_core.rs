use crate::*;

const PARTS: [&str; 3] = ["libraries", "run.bat", "run.sh"];
const JAR_HEADS: [&str; 3] = ["forge-", "neoforge-", "minecraft_server"];
const JVM_ARGS: &str = "user_jvm_args.txt";

pub(crate) fn uses_installer(core: &str) -> bool {
    matches!(core, "Forge" | "NeoForge")
}

fn is_part(name: &str) -> bool {
    let jar = name.ends_with(".jar") && !name.contains("installer") && JAR_HEADS.iter().any(|head| name.starts_with(head));
    jar || PARTS.contains(&name)
}

fn parts_in(folder: &Path) -> Vec<String> {
    let mut found: Vec<String> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| is_part(name))
        .collect();
    found.sort();
    found
}

fn main_jar(folder: &Path) -> Option<String> {
    let jars: Vec<String> = parts_in(folder).into_iter().filter(|name| name.ends_with(".jar")).collect();
    jars.iter().find(|name| !name.starts_with("minecraft_server")).cloned()
}

pub(crate) fn launch_of(folder: &Path) -> Option<(String, Option<String>)> {
    if installed_args_file(folder).is_some() {
        return Some(("script".into(), None));
    }
    main_jar(folder).map(|jar| ("jar".into(), Some(folder.join(jar).to_string_lossy().to_string())))
}

fn shift(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        move_tree(from, to)
    } else {
        move_file(from, to)
    }
}

fn unshift(from: &Path, to: &Path) {
    if !to.exists() {
        return;
    }
    if from.is_file() {
        let _ = fs::remove_file(to);
    } else {
        let _ = shift(to, from);
    }
}

pub(crate) fn swap_parts(root: &Path, incoming: &Path, outgoing: &Path) -> Result<(), String> {
    let (old, new) = (parts_in(root), parts_in(incoming));
    if old.is_empty() || new.is_empty() {
        return Err("The server jar to replace was not found.".into());
    }
    fs::create_dir_all(outgoing).map_err(|error| error.to_string())?;
    let steps =
        old.iter().map(|name| (root.join(name), outgoing.join(name))).chain(new.iter().map(|name| (incoming.join(name), root.join(name))));
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (from, to) in steps {
        let moved = shift(&from, &to);
        done.push((from, to));
        if let Err(error) = moved {
            done.iter().rev().for_each(|(from, to)| unshift(from, to));
            return Err(format!("Could not swap in the new jar, so the old one was restored: {error}"));
        }
    }
    if !root.join(JVM_ARGS).exists() && incoming.join(JVM_ARGS).is_file() {
        let _ = fs::copy(incoming.join(JVM_ARGS), root.join(JVM_ARGS));
    }
    Ok(())
}

fn names_the_core(command: &str) -> bool {
    command.contains("_args.txt") || JAR_HEADS.iter().any(|head| command.contains(head))
}

pub(crate) fn check_command(instance: &ServerInstance) -> Result<(), String> {
    if uses_installer(&instance.core) && instance.start_script.trim().is_empty() && names_the_core(&instance.custom_command) {
        return Err("This server's own start command names the current core. Clear the start command, then change the version.".into());
    }
    Ok(())
}

fn install_in(app: &AppHandle, core: &str, version: &str, build: Option<&str>, staging: &Path) -> Result<(), String> {
    let _ = fs::remove_dir_all(staging);
    fs::create_dir_all(staging).map_err(|error| format!("Could not create the upgrade staging folder: {error}"))?;
    download_server_jar(app, core, version, build, staging, "")?;
    launch_of(staging).map(|_| ()).ok_or_else(|| "The installer finished but left nothing to start. Try another build.".to_string())
}

pub(crate) fn change_here(
    app: &AppHandle,
    root: &Path,
    core: &str,
    version: &str,
    build: Option<&str>,
    stash: &Path,
    stamp: u64,
) -> Result<PathBuf, String> {
    let staging = stash.join(format!("upgrade-{stamp}"));
    let previous = stash.join(format!("previous-{stamp}-{core}"));
    let done = install_in(app, core, version, build, &staging).and_then(|_| swap_parts(root, &staging, &previous));
    let _ = fs::remove_dir_all(&staging);
    if done.is_err() {
        let _ = fs::remove_dir(&previous);
    }
    done.map(|_| previous)
}

pub(crate) fn put_back_here(root: &Path, previous: &Path, stash: &Path, stamp: u64) -> Result<(), String> {
    let leaving = stash.join(format!("rollback-{stamp}"));
    swap_parts(root, previous, &leaving)?;
    let _ = fs::remove_dir_all(previous);
    let _ = fs::remove_dir_all(&leaving);
    Ok(())
}

pub(crate) async fn change_there(
    app: &AppHandle,
    instance: &ServerInstance,
    core: &str,
    version: &str,
    build: Option<&str>,
    stash: &Path,
    stamp: u64,
) -> Result<String, String> {
    let staging = stash.join(format!("upgrade-{stamp}"));
    let packing = stash.join(format!("packed-{stamp}"));
    let packed = install_in(app, core, version, build, &staging).and_then(|_| {
        tell_job(app, "upgrade", &instance.name, "packing", 0, 0);
        let zip = backups::create_zip(&staging, "Core", &packing)?;
        fs::read(packing.join(&zip.file_name)).map_err(|error| format!("Could not read the packed file: {error}"))
    });
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&packing);
    let last = std::sync::atomic::AtomicU64::new(u64::MAX);
    let tick = |sent: u64, total: u64| {
        let step = (sent * 100).checked_div(total).unwrap_or(0);
        if last.swap(step, Ordering::Relaxed) != step {
            tell_job(app, "upgrade", &instance.name, if sent >= total { "unpacking" } else { "uploading" }, sent, total);
        }
    };
    let vault = remote::backup_vault(&instance.path);
    let incoming = remote::unpack_zip(app, &instance.remote_host, &vault, &format!("core-{stamp}"), &packed?, &tick).await?;
    tell_job(app, "upgrade", &instance.name, "swapping", 0, 0);
    let previous = format!("{vault}/previous-{stamp}-{core}");
    let swapped = remote::swap_core_parts(app, &instance.remote_host, &instance.path, &incoming, &previous).await;
    if swapped.is_err() {
        remote::drop_core_parts(app, &instance.remote_host, &[&incoming], &previous).await;
    }
    swapped.map(|_| previous)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(folder: &Path, name: &str, text: &str) {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn read(folder: &Path, name: &str) -> String {
        fs::read_to_string(folder.join(name)).unwrap_or_default()
    }

    fn args(version: &str) -> String {
        format!("libraries/net/neoforged/neoforge/{version}/{}", if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" })
    }

    fn core(folder: &Path, version: &str) {
        put(folder, &args(version), version);
        put(folder, "run.bat", &format!("java @user_jvm_args.txt @{} %*", args(version)));
        put(folder, JVM_ARGS, version);
    }

    #[test]
    fn swaps_the_core_and_puts_it_back() {
        let base = std::env::temp_dir().join(format!("monolab-installed-core-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (root, new, stash) = (base.join("server"), base.join("new"), base.join("stash"));
        core(&root, "21.1.268");
        put(&root, "mods/a.jar", "mod");
        put(&root, "world/level.dat", "world");
        core(&new, "21.1.269");
        put(&new, "neoforge-installer.jar.log", "log");
        let previous = stash.join("previous-1-NeoForge");
        swap_parts(&root, &new, &previous).unwrap();
        assert_eq!(installed_args_file(&root), Some(args("21.1.269")));
        assert!(!root.join(args("21.1.268")).exists() && !root.join("neoforge-installer.jar.log").exists());
        assert_eq!((read(&root, JVM_ARGS).as_str(), read(&root, "mods/a.jar").as_str()), ("21.1.268", "mod"));
        put_back_here(&root, &previous, &stash, 2).unwrap();
        assert_eq!(installed_args_file(&root), Some(args("21.1.268")));
        assert_eq!(read(&root, "world/level.dat"), "world");
        assert_eq!(fs::read_dir(&stash).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn keeps_the_old_core_when_the_new_one_cannot_go_in() {
        let base = std::env::temp_dir().join(format!("monolab-installed-core-fail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (root, new, out) = (base.join("server"), base.join("new"), base.join("out"));
        core(&root, "21.1.268");
        core(&new, "21.1.269");
        fs::create_dir_all(out.join("run.bat/busy")).unwrap();
        assert!(swap_parts(&root, &new, &out).is_err());
        assert_eq!(installed_args_file(&root), Some(args("21.1.268")));
        assert!(read(&root, "run.bat").contains("21.1.268"));
        assert_eq!(installed_args_file(&new), Some(args("21.1.269")));
        assert!(swap_parts(&root, &base.join("none"), &out).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn finds_how_an_old_forge_starts() {
        let base = std::env::temp_dir().join(format!("monolab-installed-core-old-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        put(&base, "minecraft_server.1.16.5.jar", "a");
        put(&base, "forge-1.16.5-36.2.42-installer.jar", "a");
        assert_eq!(launch_of(&base), None);
        put(&base, "forge-1.16.5-36.2.42.jar", "a");
        let (mode, jar) = launch_of(&base).unwrap();
        assert_eq!(mode, "jar");
        assert!(jar.unwrap().ends_with("forge-1.16.5-36.2.42.jar"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_command_that_names_the_core_is_found() {
        assert!(names_the_core("java @user_jvm_args.txt @libraries/net/neoforged/neoforge/21.1.200/win_args.txt"));
        assert!(names_the_core("java -jar forge-1.16.5-36.2.42.jar"));
        assert!(!names_the_core("java -jar server.jar nogui"));
    }
}
