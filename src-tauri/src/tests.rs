#[test]
fn saves_without_a_hash_like_before() {
    assert!(!super::saved_since(Some("a: 1"), None));
    assert!(!super::saved_since(None, None));
}

#[test]
fn refuses_when_the_file_changed() {
    let opened = crate::studio::hash("a: 1");
    assert!(!super::saved_since(Some("a: 1"), Some(&opened)));
    assert!(super::saved_since(Some("a: 2"), Some(&opened)));
    assert!(super::saved_since(None, Some(&opened)));
}

#[test]
fn hash_is_of_the_text_the_editor_got() {
    let text = "a: 1\r\nb: 2\r\n";
    assert!(!super::saved_since(Some(text), Some(&crate::studio::hash(text))));
    assert!(super::saved_since(Some(text), Some(&crate::studio::hash("a: 1\nb: 2\n"))));
}

#[test]
fn monolink_windows_only_reach_their_own_host() {
    let host = relay_proto::DeviceId([7; 16]);
    let other = relay_proto::DeviceId([9; 16]);
    let teammate = super::monolink_label(&host, "team-1");
    let call = |peer: &relay_proto::DeviceId, team: &str, command: &str| serde_json::json!({ "peer": peer.text(), "team": team, "command": command, "body": "{}" });
    let guard = |label: &str, command: &str, args: serde_json::Value| super::monolink_guard(label, command, Some(&args));
    assert!(guard("main", "set_custom_command", serde_json::json!({})).is_none());
    assert!(guard("main", "monolink_call", call(&host, "team-1", "__team_log")).is_none());
    assert!(guard("main", "monolink_call", call(&host, "team-1", "send_command")).is_some());
    assert!(guard(&teammate, "monolink_call", call(&host, "team-1", "send_command")).is_none());
    assert!(guard(&teammate, "monolink_call", call(&other, "team-1", "list_instances")).is_some());
    assert!(guard(&teammate, "monolink_call", call(&host, "", "list_instances")).is_some());
    assert!(guard(&teammate, "monolink_call", call(&host, "team-1", "list_instances")).is_none());
    assert!(guard(&teammate, "monolink_call", call(&host, "team-2", "list_instances")).is_some());
    assert!(guard(&teammate, "monolink_team_route", serde_json::json!({ "team": "team-1", "host": host.text() })).is_none());
    assert!(guard(&teammate, "set_custom_command", serde_json::json!({})).is_some());
    assert!(guard(&teammate, "read_editable_file", serde_json::json!({})).is_some());
    assert!(super::monolink_guard(&teammate, "monolink_call", None).is_some());
    assert!(guard(&teammate, "monolink_close", call(&host, "team-1", "")).is_none());
    assert!(guard(&teammate, "monolink_close", call(&other, "team-1", "")).is_some());
}

#[test]
fn switches_only_between_cores_that_keep_worlds_and_plugins() {
    assert_eq!(super::core_after("Paper", None).unwrap(), "Paper");
    assert_eq!(super::core_after("Paper", Some("Purpur")).unwrap(), "Purpur");
    assert_eq!(super::core_after("Vanilla", Some("Leaf")).unwrap(), "Leaf");
    assert!(super::core_after("Paper", Some("Vanilla")).is_err());
    assert!(super::core_after("Fabric", Some("Paper")).is_err());
    assert_eq!(super::core_after("Fabric", Some("Fabric")).unwrap(), "Fabric");
}

#[test]
fn map_cache_drops_the_least_recently_used() {
    let mut cache = super::Lru::new(4);
    for at in 0..4 {
        cache.insert(at, at);
    }
    assert_eq!(cache.get(&0), Some(&0));
    cache.insert(4, 4);
    assert_eq!(cache.map.len(), 3);
    assert!(cache.get(&0).is_some() && cache.get(&4).is_some() && cache.get(&1).is_none());
}

#[test]
fn zips_a_folder_and_a_file_without_itself() {
    use std::io::Write;
    let dir = std::env::temp_dir().join(format!("se-zip-{}", super::unix_now()));
    std::fs::create_dir_all(dir.join("plugins/sub")).unwrap();
    std::fs::write(dir.join("plugins/a.jar"), b"a").unwrap();
    std::fs::write(dir.join("plugins/sub/b.yml"), b"b").unwrap();
    std::fs::write(dir.join("server.properties"), b"p").unwrap();
    let target = dir.join("out.zip");
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&target).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    super::zip_into(&mut writer, &dir, &dir.join("plugins"), &target, options).unwrap();
    super::zip_into(&mut writer, &dir, &dir.join("server.properties"), &target, options).unwrap();
    super::zip_into(&mut writer, &dir, &target, &target, options).unwrap();
    writer.finish().unwrap().flush().unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
    let names: Vec<String> = (0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect();
    assert!(names.contains(&"plugins/a.jar".to_string()), "{names:?}");
    assert!(names.contains(&"plugins/sub/b.yml".to_string()), "{names:?}");
    assert!(names.contains(&"server.properties".to_string()), "{names:?}");
    assert!(!names.iter().any(|one| one.contains("out.zip")), "it included itself: {names:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn keeps_file_names_inside_their_folder() {
    assert_eq!(super::parent_of("plugins/Foo.jar"), "plugins");
    assert_eq!(super::parent_of(r"plugins\deep\Foo.jar"), "plugins/deep");
    assert_eq!(super::parent_of("/server.properties"), "");
    assert_eq!(super::parent_of("world"), "");
    assert_eq!(super::plain_name("  Foo.jar ").unwrap(), "Foo.jar");
    assert!(super::plain_name("").is_err());
    assert!(super::plain_name("../x").is_err());
    assert!(super::plain_name(r"a\b").is_err());
}

#[test]
fn moves_an_old_folder_even_when_the_new_one_is_there() {
    let dir = std::env::temp_dir().join(format!("se-tidy-{}", super::unix_now()));
    let old = dir.join("server/.monolab-backups");
    let new = dir.join("data/backups");
    std::fs::create_dir_all(old.join("addons")).unwrap();
    std::fs::write(old.join("1-manual.zip"), b"new").unwrap();
    std::fs::write(old.join("addons/9-mine.jar"), b"jar").unwrap();
    std::fs::create_dir_all(&new).unwrap();
    std::fs::write(new.join("1-manual.zip"), b"first").unwrap();

    super::move_tree(&old, &new).unwrap();

    assert!(!old.exists(), "the old folder is still there");
    assert!(new.join("addons/9-mine.jar").is_file(), "the subfolder did not come along");
    assert_eq!(std::fs::read(new.join("1-manual.zip")).unwrap(), b"first", "overwrote something already moved");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn copies_a_server_folder_with_a_progress_count() {
    let dir = std::env::temp_dir().join(format!("se-copy-test-{}", super::unix_now()));
    let source = dir.join("src");
    std::fs::create_dir_all(source.join("world/region")).unwrap();
    std::fs::create_dir_all(source.join(".monolab-backups")).unwrap();
    std::fs::write(source.join("server.jar"), b"jar").unwrap();
    std::fs::write(source.join("world/level.dat"), b"lvl").unwrap();
    std::fs::write(source.join("world/region/r.0.0.mca"), b"mca").unwrap();
    std::fs::write(source.join(".monolab-backups/old.zip"), b"zip").unwrap();

    assert_eq!(super::count_files(&source), 3);
    let destination = super::free_folder(&dir);
    let folder_name = destination.file_name().unwrap().to_str().unwrap().to_string();
    assert!(folder_name.strip_prefix("server_").is_some_and(|digits| digits.len() == 6 && digits.chars().all(|one| one.is_ascii_digit())));
    let mut ticks = 0;
    super::copy_instance_folder(&source, &destination, &mut || ticks += 1).unwrap();
    assert_eq!(ticks, 3);
    assert!(destination.join("world/region/r.0.0.mca").is_file());
    assert!(!destination.join(".monolab-backups").exists());
    assert!(source.join("server.jar").is_file());
    std::fs::create_dir_all(&destination).unwrap();
    let again = super::free_folder(&dir);
    assert_ne!(again, destination);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pours_a_folder_into_one_that_is_already_there() {
    let dir = std::env::temp_dir().join(format!("se-merge-test-{}", super::unix_now()));
    let from = dir.join("new/pack");
    let to = dir.join("server/pack");
    std::fs::create_dir_all(from.join("assets")).unwrap();
    std::fs::create_dir_all(to.join("assets")).unwrap();
    std::fs::write(from.join("config.yml"), b"new").unwrap();
    std::fs::write(from.join("newfile.txt"), b"fresh").unwrap();
    std::fs::write(from.join("assets/image.txt"), b"art").unwrap();
    std::fs::write(to.join("config.yml"), b"old").unwrap();
    std::fs::write(to.join("existing.txt"), b"keep").unwrap();
    std::fs::write(to.join("assets/old-image.txt"), b"keep").unwrap();

    let ticks = std::cell::Cell::new(0_u32);
    let sent = super::copy_tree_counting(&from, &to, &|| ticks.set(ticks.get() + 1)).unwrap();
    assert_eq!(sent, 3);
    assert_eq!(ticks.get(), 3);
    assert_eq!(std::fs::read(to.join("config.yml")).unwrap(), b"new", "same name is replaced with the new one");
    assert!(to.join("newfile.txt").is_file(), "a new file was added");
    assert!(to.join("assets/image.txt").is_file(), "including inner folders");
    assert!(to.join("existing.txt").is_file(), "existing files stay");
    assert!(to.join("assets/old-image.txt").is_file(), "including what was inside");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reads_an_animated_texture_mcmeta() {
    let plain =
        super::read_animation(r#"{ "animation": { "frametime": 3, "interpolate": true, "width": 16, "height": 16 } }"#).expect("animation");
    assert_eq!(plain.frametime, 3);
    assert!(plain.interpolate);
    assert_eq!((plain.width, plain.height), (16, 16));
    assert!(plain.frames.is_empty(), "frames play in order when none are given");

    let picked = super::read_animation(r#"{ "animation": { "frames": [0, 1, { "index": 2, "time": 10 }, 3] } }"#).expect("animation");
    assert_eq!(picked.frametime, 1, "one tick when not given");
    assert_eq!(picked.frames.iter().map(|one| (one.index, one.time)).collect::<Vec<_>>(), vec![(0, 0), (1, 0), (2, 10), (3, 0)]);

    assert!(super::read_animation(r#"{ "pack": { "pack_format": 34 } }"#).is_none());
    assert!(super::read_animation("{ this is not json }").is_none());
}

#[test]
fn reads_which_server_a_modpack_wants() {
    let fabric = serde_json::json!({
        "name": "Fabulously Optimized",
        "dependencies": { "minecraft": "1.21.1", "fabric-loader": "0.16.5" }
    });
    let target = super::modpack_target(&fabric).unwrap();
    assert_eq!(target.core, "Fabric");
    assert_eq!(target.version, "1.21.1");
    assert_eq!(target.build, "0.16.5");
    assert_eq!(target.name, "Fabulously Optimized");
    let neo = serde_json::json!({
        "dependencies": { "minecraft": "1.21.1", "neoforge": "21.1.72" }
    });
    let target = super::modpack_target(&neo).unwrap();
    assert_eq!((target.core.as_str(), target.build.as_str()), ("NeoForge", "21.1.72"));
    assert_eq!(target.name, "Modpack server");
    let quilt = serde_json::json!({
        "dependencies": { "minecraft": "1.20.1", "quilt-loader": "0.26.0" }
    });
    assert!(super::modpack_target(&quilt).unwrap_err().contains("Quilt"));
    let plain = serde_json::json!({ "dependencies": { "minecraft": "1.21.4" } });
    assert_eq!(super::modpack_target(&plain).unwrap().core, "Vanilla");
}

#[test]
fn guesses_what_a_java_process_is() {
    let cases: &[(&str, &str, Option<&str>)] = &[
        (
            r#""C:\Program Files\Java\jdk-21\bin\java.exe" -Xmx4G -jar "D:\smp\paper-1.21.4-232.jar" nogui"#,
            "Paper 1.21.4 server",
            Some("smp · paper-1.21.4-232.jar"),
        ),
        (
            r"java -Xms2G -jar C:/servers/hardcore/purpur-1.21.1-2333.jar nogui",
            "Purpur 1.21.1 server",
            Some("hardcore · purpur-1.21.1-2333.jar"),
        ),
        (r"java -jar C:/mc/folia-26.1.2-15.jar nogui", "Folia 26.1.2 server", Some("mc · folia-26.1.2-15.jar")),
        (
            r"java -jar fabric-server-mc.1.21.4-loader.0.16.9-launcher.1.0.1.jar nogui",
            "Fabric 1.21.4 server",
            Some("fabric-server-mc.1.21.4-loader.0.16.9-launcher.1.0.1.jar"),
        ),
        (r"java -jar D:/proxy/velocity-3.4.0.jar", "Velocity 3.4.0 server", Some("proxy · velocity-3.4.0.jar")),
        (r"java -Xmx2G -jar C:/vanilla/server.jar nogui", "Minecraft server", Some("vanilla · server.jar")),
        (
            r"javaw.exe -cp C:/Users/me/AppData/Roaming/.minecraft/libraries/... net.minecraft.client.main.Main --username me --gameDir C:/Users/me/AppData/Roaming/.minecraft",
            "Minecraft game",
            Some("Not a server"),
        ),
        (r"java -jar C:/tools/jetbrains/gradle-wrapper.jar --daemon", "Other Java program", Some("jetbrains · gradle-wrapper.jar")),
    ];
    for (command, expected, why) in cases {
        let (label, detail) = super::guess_java(command);
        assert_eq!(&label, expected, "command line: {command}");
        assert_eq!(detail.as_deref(), *why, "command line: {command}");
    }
}
#[test]
fn knows_when_the_server_finished_starting() {
    assert!(super::is_ready_line("[13:54:20 INFO]: Done (10.725s)! For help, type \"help\""));
    assert!(super::is_ready_line("2026-08-30 15:36:37  INFO main pumpkin: Started server; took 57ms"));
    assert!(!super::is_ready_line("[13:54:10 INFO]: Preparing spawn area: 42%"));
    assert!(!super::is_ready_line("[13:54:11 INFO]: Done preparing level \"world\" (2.054s)"));
}

#[test]
fn strips_the_colour_codes_pumpkin_prints() {
    let esc = '\u{1b}';
    let line = format!(
            "{esc}[2m2026-08-26 15:36:37{esc}[0m {esc}[32m INFO{esc}[0m main {esc}[2mpumpkin{esc}[0m{esc}[2m:{esc}[0m Started server; took {esc}[33m57ms{esc}[0m"
        );
    assert_eq!(super::strip_ansi(&line), "2026-08-26 15:36:37  INFO main pumpkin: Started server; took 57ms");
    let plain = "[15:36:37 INFO]: Done (1.234s)! For help, type \"help\"";
    assert_eq!(super::strip_ansi(plain), plain);
    assert_eq!(super::strip_ansi(&format!("{esc}[1;31;40mred{esc}[0m")), "red");
    assert_eq!(super::strip_ansi(&format!("{esc}[2Jend")), "end");
}

#[test]
fn encodes_a_form_body() {
    assert_eq!(super::percent_encode("abcXYZ019-_.~"), "abcXYZ019-_.~");
    assert_eq!(super::percent_encode("a b"), "a%20b");
    assert_eq!(super::percent_encode("a+b&c=d"), "a%2Bb%26c%3Dd");
    assert_eq!(super::percent_encode("\n"), "%0A");
    assert_eq!(super::percent_encode("\u{AC00}"), "%EA%B0%80");
}

#[test]
fn opens_anything_that_is_text() {
    use std::path::Path;
    let can = |name: &str| super::editable_file(Path::new(name));
    assert!(can("run.bat"));
    assert!(can("start.sh"));
    assert!(can("latest.log"));
    assert!(can("user_jvm_args.txt"));
    assert!(can("pumpkin.toml"));
    assert!(can("Dockerfile"));
    assert!(can("server.properties"));
    assert!(can("ops.json"));
    assert!(!can("server.jar"));
    assert!(!can("r.0.0.mca"));
    assert!(!can("level.dat"));
    assert!(!can("pack.png"));
    assert!(!can("world.zip"));
}

#[test]
fn finds_player_files_in_both_layouts() {
    let root = std::env::temp_dir().join("monolab-player-file-test");
    std::fs::remove_dir_all(&root).ok();

    let modern = root.join("world/players/data");
    std::fs::create_dir_all(&modern).unwrap();
    std::fs::write(modern.join("a.dat"), b"x").unwrap();
    assert_eq!(super::player_file(&root, "world", "data", "a.dat"), Some(modern.join("a.dat")));

    let old = root.join("world/playerdata");
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("b.dat"), b"x").unwrap();
    assert_eq!(super::player_file(&root, "world", "data", "b.dat"), Some(old.join("b.dat")));

    let stats = root.join("world/stats");
    std::fs::create_dir_all(&stats).unwrap();
    std::fs::write(stats.join("c.json"), b"{}").unwrap();
    assert_eq!(super::player_file(&root, "world", "stats", "c.json"), Some(stats.join("c.json")));

    assert_eq!(super::player_file(&root, "world", "data", "missing.dat"), None);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn finds_the_args_file_a_run_script_uses() {
    let mine = if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" };
    let folder = std::env::temp_dir().join("monolab-args-test");
    std::fs::remove_dir_all(&folder).ok();
    let deep = folder.join("libraries/net/neoforged/neoforge/21.1.248");
    std::fs::create_dir_all(&deep).unwrap();
    std::fs::write(deep.join(mine), "--launchTarget forgeserver").unwrap();
    std::fs::write(
        folder.join("run.bat"),
        "@echo off\nREM note\njava @user_jvm_args.txt              @libraries/net/neoforged/neoforge/21.1.248/win_args.txt %*\npause\n",
    )
    .unwrap();
    let wanted = format!("libraries/net/neoforged/neoforge/21.1.248/{mine}");
    assert_eq!(super::script_args_file(&folder).unwrap(), wanted);

    std::fs::remove_file(folder.join("run.bat")).unwrap();
    let newer = folder.join("libraries/net/neoforged/neoforge/21.1.251");
    std::fs::create_dir_all(&newer).unwrap();
    std::fs::write(newer.join(mine), "x").unwrap();
    let older = folder.join("libraries/net/neoforged/neoforge/21.1.77");
    std::fs::create_dir_all(&older).unwrap();
    std::fs::write(older.join(mine), "x").unwrap();
    assert_eq!(super::script_args_file(&folder).unwrap(), format!("libraries/net/neoforged/neoforge/21.1.251/{mine}"));
    assert_eq!(super::detect_launch_mode("Custom", &folder), "script");

    std::fs::remove_dir_all(folder.join("libraries")).unwrap();
    let forge = folder.join("libraries/net/minecraftforge/forge/1.20.1-47.2.0");
    std::fs::create_dir_all(&forge).unwrap();
    std::fs::write(forge.join(mine), "x").unwrap();
    assert!(super::script_args_file(&folder).unwrap().contains("forge/1.20.1-47.2.0"));

    std::fs::remove_dir_all(folder.join("libraries")).unwrap();
    assert!(super::script_args_file(&folder).is_err());
    assert_ne!(super::detect_launch_mode("NeoForge", &folder), "script");
    std::fs::remove_dir_all(&folder).ok();
}

use super::parse_tps_line;

#[test]
fn unwraps_a_zipped_server_folder() {
    let names = |list: &[&str]| list.iter().map(|one| one.to_string()).collect::<Vec<_>>();
    assert_eq!(super::archive_root_prefix(&names(&["Pack/server.jar", "Pack/eula.txt"])), Some("Pack/".into()));
}

#[test]
fn unpacks_where_you_point_it() {
    use super::chosen_root;
    let here = std::env::temp_dir().join("se-chosen-root");
    std::fs::create_dir_all(&here).unwrap();

    assert_eq!(chosen_root(None).unwrap(), None);
    assert_eq!(chosen_root(Some("   ")).unwrap(), None);

    let got = chosen_root(Some(here.to_str().unwrap())).unwrap().unwrap();
    assert_eq!(got, here.canonicalize().map(super::plain_path).unwrap());

    let missing = here.join("missing-folder");
    assert!(chosen_root(Some(missing.to_str().unwrap())).is_err());

    let _ = std::fs::remove_dir_all(&here);
}

#[test]
fn relabels_servers_registered_before_the_sniffer() {
    use super::{resniff_unknown_cores, ServerInstance};
    let here = std::env::temp_dir().join("se-resniff");
    let _ = std::fs::remove_dir_all(&here);
    let paper = here.join("paper");
    std::fs::create_dir_all(paper.join("plugins")).unwrap();
    let bare = here.join("bare");
    std::fs::create_dir_all(&bare).unwrap();
    let make = |path: &std::path::Path, core: &str| ServerInstance {
        id: String::new(),
        name: String::new(),
        path: path.to_string_lossy().to_string(),
        core: core.into(),
        version: "Needs review".into(),
        launch_mode: super::default_launch_mode(),
        server_jar: None,
        java_path: "java".into(),
        max_memory_mib: 4096,
        min_memory_mib: 4096,
        jvm_args: String::new(),
        port: 25565,
        sort_order: 0,
        group: String::new(),
        start_with_app: false,
        crash_restart: false,
        core_build: String::new(),
        created_at: 0,
        last_run_at: 0,
        custom_command: String::new(),
        start_script: String::new(),
        start_script_hash: String::new(),
        remote_host: String::new(),
        linked: false,
        panel_host: String::new(),
        panel_server: String::new(),
        panel_daemon: String::new(),
        named: false,
        memory_default: false,
        jvm_default: false,
        test_of: String::new(),
    };
    let mut instances =
        vec![make(&paper, super::server::sniff::UNKNOWN), make(&bare, super::server::sniff::UNKNOWN), make(&paper, "Fabric")];
    assert!(resniff_unknown_cores(&mut instances));
    assert_eq!(instances[0].core, "Paper");
    assert_eq!(instances[1].core, super::server::sniff::UNKNOWN);
    assert_eq!(instances[2].core, "Fabric");
    assert!(!resniff_unknown_cores(&mut instances));
    let _ = std::fs::remove_dir_all(&here);
}

#[test]
fn waiting_mods_are_named_without_the_file_ending() {
    for file in ["beta-2.3.jar", "beta-2.3.jar.disabled", "beta-2.3.wasm.deactivated"] {
        assert_eq!(super::plain_title(file), "beta-2.3");
    }
    assert_eq!(super::port_in("#x\nquery.port=1\nserver-port = 25641\n"), Some(25641));
    assert_eq!(super::port_in("server-port=\n"), None);
}

#[test]
fn the_shown_port_follows_the_file() {
    let root = std::env::temp_dir().join(format!("monolab-port-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("server.properties"), "server-port=25617\n").unwrap();
    let text = serde_json::json!({ "id": "a", "name": "a", "path": root, "core": "Paper", "version": "1.21.11", "javaPath": "java", "maxMemoryMib": 1024, "jvmArgs": "", "launchMode": "java", "createdAt": 0, "port": 25565 });
    let mut one: super::ServerInstance = serde_json::from_value(text).unwrap();
    assert_eq!(super::backend_port(&one), 25617);
    assert_eq!(super::server::commands::start_target_of(&one), "-jar server.jar nogui");
    std::fs::write(root.join("my paper.jar"), "x").unwrap();
    assert_eq!(super::server::commands::start_target_of(&one), "-jar \"my paper.jar\" nogui");
    let args = root.join("libraries/net/neoforged/neoforge/21.1.1");
    std::fs::create_dir_all(&args).unwrap();
    std::fs::write(args.join(if cfg!(windows) { "win_args.txt" } else { "unix_args.txt" }), "x").unwrap();
    one.core = "NeoForge".into();
    assert!(super::server::commands::start_target_of(&one).starts_with("@libraries/net/neoforged/neoforge/21.1.1/"));
    one.remote_host = "far".into();
    assert_eq!(super::backend_port(&one), 25565);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn makes_english_folder_names() {
    use super::ascii_folder_name;
    assert_eq!(ascii_folder_name("Server 3"), "server_3");
    assert_eq!(ascii_folder_name("My Server"), "my_server");
    assert_eq!(ascii_folder_name("\u{C11C}\u{BC84}"), "server");
    assert_eq!(ascii_folder_name("  survival  world  "), "survival_world");
    assert_eq!(ascii_folder_name("Paper 1.21.4"), "paper_1_21_4");
}

#[test]
fn reads_tps_from_the_value_list_not_the_timestamp() {
    let snapshot = parse_tps_line("[13:45:22 INFO]: TPS from last 1m, 5m, 15m: 19.8, 20.0, 20.0").expect("should recognise the TPS line");
    assert_eq!(snapshot.tps, Some(19.8));
    assert_eq!(snapshot.mspt, None);
}

#[test]
fn reads_tps_with_color_codes() {
    let snapshot = parse_tps_line("[13:45:22 INFO]: TPS from last 1m, 5m, 15m: §a20.0, §a20.0, §a20.0")
        .expect("should recognise it even with color codes");
    assert_eq!(snapshot.tps, Some(20.0));
}

#[test]
fn reads_average_tick_time_from_the_numeric_row() {
    let snapshot = parse_tps_line("[13:45:22 INFO]: ◴ 1.2/0.5/8.0, 1.3/0.4/9.1, 1.4/0.3/22.0").expect("should recognise the MSPT line");
    assert_eq!(snapshot.mspt, Some(1.2));
    assert_eq!(snapshot.tps, None);
}

#[test]
fn ignores_ordinary_log_lines() {
    assert!(parse_tps_line("[13:45:22 INFO]: Steve joined the game").is_none());
    assert!(parse_tps_line("[13:45:22 INFO]: Done (12.345s)! For help, type \"help\"").is_none());
}
