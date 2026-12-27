use super::*;

#[test]
fn each_server_keeps_its_own_backups() {
    assert_eq!(backup_vault("/srv/mc/aero/"), "/srv/mc/aero/../.monolab-backups/aero");
    assert_ne!(backup_vault("/srv/mc/aero"), backup_vault("/srv/mc/lobby"));
}

#[test]
fn reads_files_and_sizes_from_a_tar_listing() {
    let listing = [
        "drwxr-xr-x mc/mc         0 2026-10-28 12:00 ./",
        "-rw-r--r-- mc/mc        42 2026-10-28 12:00 ./server.properties",
        "-rw-r--r-- mc/mc   1048576 2026-10-28 12:01 ./world/region/r.0.0.mca",
        "-rw-r--r-- mc/mc         7 2026-10-28 12:01 ./notes/my  file.txt",
        "lrwxrwxrwx mc/mc         0 2026-10-28 12:01 ./link -> server.properties",
    ]
    .join("\n");
    assert_eq!(
        tar_files(&listing),
        vec![
            ("server.properties".to_string(), 42),
            ("world/region/r.0.0.mca".to_string(), 1_048_576),
            ("notes/my  file.txt".to_string(), 7),
        ]
    );
}

#[test]
#[ignore]
fn runs_on_the_real_host() {
    let data = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("com.monolab.desktop");
    let hosts: Vec<SshHost> = serde_json::from_str(&std::fs::read_to_string(data.join("ssh-hosts.json")).unwrap()).unwrap();
    let secrets: HashMap<String, String> =
        crate::app::store::read_secret(&data.join("ssh-secrets.json")).ok().flatten().unwrap_or_default();
    let one = hosts.first().expect("no SSH server registered");
    let command = std::env::var("SE_SSH_RUN").unwrap_or_else(|_| "uname -a".into());
    let out = tauri::async_runtime::block_on(async {
        let conn = dial_with(one, secrets.get(&one.id).cloned()).await?;
        conn.run(&command).await
    })
    .unwrap();
    println!("code {}\n{}\n{}", out.code, out.stdout, out.stderr);
}

#[test]
#[ignore]
fn opens_many_sftp_at_once() {
    let data = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("com.monolab.desktop");
    let hosts: Vec<SshHost> = serde_json::from_str(&std::fs::read_to_string(data.join("ssh-hosts.json")).unwrap()).unwrap();
    let secrets: HashMap<String, String> =
        crate::app::store::read_secret(&data.join("ssh-secrets.json")).ok().flatten().unwrap_or_default();
    let one = hosts.first().expect("no SSH server registered");
    tauri::async_runtime::block_on(async {
        let conn = dial_with(one, secrets.get(&one.id).cloned()).await.unwrap();
        if std::env::var("SE_SEQ").is_ok() {
            for i in 0..12 {
                let got = conn.sftp().await;
                println!("seq {i}: {}", got.as_ref().map(|_| "ok".to_string()).unwrap_or_else(|e| e.clone()));
                drop(got);
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            return;
        }
        let jobs = (0..12).map(|_| {
            let conn = conn.clone();
            async move {
                let sftp = conn.sftp().await?;
                let found = sftp.read_dir(".").await.map_err(|e| e.to_string())?;
                tokio::time::sleep(Duration::from_millis(300)).await;
                Ok::<usize, String>(found.into_iter().count())
            }
        });
        let results = futures_util::future::join_all(jobs).await;
        let failed: Vec<_> = results.iter().filter(|one| one.is_err()).collect();
        println!("ok {} · failed {:?}", results.len() - failed.len(), failed);
        assert!(failed.is_empty());
    });
}

#[test]
#[ignore]
fn pulls_real_map_tiles() {
    let data = std::path::PathBuf::from(std::env::var("APPDATA").unwrap()).join("com.monolab.desktop");
    let hosts: Vec<SshHost> = serde_json::from_str(&std::fs::read_to_string(data.join("ssh-hosts.json")).unwrap()).unwrap();
    let secrets: HashMap<String, String> =
        crate::app::store::read_secret(&data.join("ssh-secrets.json")).ok().flatten().unwrap_or_default();
    let one = hosts.first().expect("no SSH server registered");
    let src = std::env::var("SE_MAP_SRC").unwrap();
    let out = std::path::PathBuf::from(std::env::var("SE_MAP_DIR").unwrap());
    let realms = std::env::var("SE_MAP_REALMS").unwrap();
    tauri::async_runtime::block_on(async {
        let conn = dial_with(one, secrets.get(&one.id).cloned()).await.unwrap();
        let sftp = conn.sftp().await.unwrap();
        std::fs::create_dir_all(&out).unwrap();
        for name in ["palette.json", "grass.png", "foliage.png"] {
            if let Ok(bytes) = sftp.read(format!("{src}/{name}")).await {
                std::fs::write(out.join(name), bytes).unwrap();
            }
        }
        for realm in realms.split(',') {
            std::fs::create_dir_all(out.join(realm)).unwrap();
            let mut count = 0;
            for item in sftp.read_dir(format!("{src}/{realm}")).await.unwrap() {
                let bytes = sftp.read(format!("{src}/{realm}/{}", item.file_name())).await.unwrap();
                std::fs::write(out.join(realm).join(item.file_name()), bytes).unwrap();
                count += 1;
            }
            println!("{realm}: {count}");
        }
    });
}

#[test]
fn finds_servers_running_outside_the_app() {
    let text = "@sessions\n\
                    mc 100\n\
                    se-b 400\n\
                    @procs\n\
                    300 /home/u/server/paperserver\n\
                    500 /home/u/server/fabric\n\
                    700 /home/u/server/vanilla\n\
                    @tree\n\
                    300 200\n200 100\n100 1\n500 400\n400 1\n700 1\n";
    let servers = [
        ("a".to_string(), "/home/u/server/paperserver".to_string()),
        ("b".to_string(), "/home/u/server/fabric".to_string()),
        ("c".to_string(), "/home/u/server/vanilla".to_string()),
        ("d".to_string(), "/home/u/server/none".to_string()),
    ];
    let seen = read_live_state(text, &servers);

    assert_eq!(seen["a"].pid, 300);
    assert_eq!(seen["a"].session, "mc");
    assert!(!seen["a"].ours);

    assert_eq!(seen["b"].session, "se-b");
    assert!(seen["b"].ours);

    assert_eq!(seen["c"].pid, 700);
    assert_eq!(seen["c"].session, "");

    assert!(!seen.contains_key("d"));
}

#[test]
fn uses_the_java_you_picked() {
    let line = launch_line("", "/usr/lib/jvm/java-21 openjdk/bin/java", &jar("a.jar"), 1, 2, "").unwrap();
    assert!(line.starts_with("'/usr/lib/jvm/java-21 openjdk/bin/java' "));
    assert!(launch_line("", "/bin/sh", &jar("a.jar"), 1, 2, "").is_err());
    assert!(launch_line("", "bin/java", &jar("a.jar"), 1, 2, "").is_err());
    assert!(launch_line("", "/opt/../bin/java", &jar("a.jar"), 1, 2, "").is_err());
}

#[test]
fn reads_the_javas_on_a_box() {
    let found = read_javas(
            "J\t/usr/bin/java\tpath\topenjdk version \"25.0.4.1\" 2026-07-15\n             J\t/usr/lib/jvm/java-21-openjdk-amd64/bin/java\tfolder\topenjdk version \"21.0.8\" 2025-07-15\n             J\t/opt/broken/bin/java\tfolder\t/opt/broken/bin/java: cannot execute\n             stray line\n",
        );
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].major, 25);
    assert_eq!(found[0].source, "PATH default");
    assert_eq!(found[1].major, 21);
    assert_eq!(found[1].source, "java-21-openjdk-amd64");
}

fn jar(name: &str) -> Launch {
    Launch { jar: name.into(), ..Launch::default() }
}

#[test]
fn launches_an_installed_server_by_its_args_file() {
    let text = "neoforge-21.1.251-installer.jar\n@args\n\
                    @libraries/net/neoforged/neoforge/21.1.251/unix_args.txt\n\
                    libraries/net/neoforged/neoforge/21.1.77/unix_args.txt\n\
                    libraries/net/neoforged/neoforge/21.1.251/unix_args.txt\n@user\nyes\n";
    let launch = read_launch(text, "", "Custom");
    assert_eq!(launch.jar, "");
    assert_eq!(launch.args, "libraries/net/neoforged/neoforge/21.1.251/unix_args.txt");
    assert!(launch.user_args);
    let line = launch_line("", "java", &launch, 1024, 4096, "").unwrap();
    assert!(
        line.ends_with("@user_jvm_args.txt -Xms1024M -Xmx4096M '@libraries/net/neoforged/neoforge/21.1.251/unix_args.txt' nogui"),
        "{line}"
    );
    assert!(!line.contains("-jar"), "{line}");

    let bare = read_launch(
        "@args\nlibraries/net/neoforged/neoforge/21.1.77/unix_args.txt\n\
             libraries/net/neoforged/neoforge/21.1.251/unix_args.txt\n@user\n",
        "",
        "NeoForge",
    );
    assert!(bare.args.contains("21.1.251"));
    assert!(!launch_line("", "java", &bare, 1, 2, "").unwrap().contains("user_jvm_args"));

    let paper = read_launch("paper.jar\n@args\n@user\n", "paper.jar", "Paper");
    assert_eq!(paper, jar("paper.jar"));
}

#[test]
fn launches_a_server_copied_from_windows() {
    let text = "@args\n@libraries/net/neoforged/neoforge/21.1.251/win_args.txt\n\
                    libraries/net/neoforged/neoforge/21.1.251/win_args.txt\n@user\nyes\n";
    let launch = read_launch(text, "", "Custom");
    assert_eq!(launch.args, "libraries/net/neoforged/neoforge/21.1.251/unix_args.txt");
    assert_eq!(launch.from_win, "libraries/net/neoforged/neoforge/21.1.251/win_args.txt");

    let both = read_launch(
        "@args\nlibraries/net/neoforged/forge/1.20.1-47.1.106/win_args.txt\n\
             libraries/net/neoforged/forge/1.20.1-47.1.106/unix_args.txt\n@user\n",
        "",
        "NeoForge",
    );
    assert_eq!(both.args, "libraries/net/neoforged/forge/1.20.1-47.1.106/unix_args.txt");
    assert_eq!(both.from_win, "");

    let none = read_launch("@args\n@user\n", "", "NeoForge");
    assert!(launch_line("", "java", &none, 1, 2, "").unwrap_err().contains("unix_args"));
}

#[test]
fn builds_a_launch_line() {
    let line = launch_line("", "java", &jar("paper-1.21.8.jar"), 2048, 4096, "-XX:+UseG1GC").unwrap();
    assert!(line.starts_with("java "), "{line}");
    assert!(line.contains("-Xms2048M -Xmx4096M"), "{line}");
    assert!(line.contains("-XX:+UseG1GC"), "{line}");
    assert!(line.contains("-jar 'paper-1.21.8.jar' nogui"), "{line}");
    assert_eq!(launch_line("java -jar mine.jar", "java", &jar("x.jar"), 1, 2, "").unwrap(), "java -jar mine.jar");
    assert!(launch_line("", "java", &jar("  "), 1, 2, "").is_err());
}

#[test]
fn makes_a_session_name_tmux_can_hold() {
    assert_eq!(Holder::session("instance-a1b2"), "ml-instance-a1b2");
    assert_eq!(Holder::session("a.b/c"), "ml-a-b-c");
    assert!(Holder::owns("a.b/c", "ml-a-b-c") && Holder::owns("a.b/c", "se-a-b-c"));
    assert!(!Holder::owns("a.b/c", "mc"));
}

#[test]
fn sends_a_console_line_as_one_piece() {
    let line = Holder::Tmux.send("ml-x", "say hi; rm -rf /");
    assert!(line.contains("'say hi; rm -rf /'"), "{line}");
    assert!(line.contains("send-keys -t 'ml-x' -l"), "{line}");
    assert!(line.contains("Enter"), "{line}");

    let screen = Holder::Screen.send("ml-x", "stop");
    assert!(screen.contains("stuff 'stop\n'"), "{screen}");
}

#[test]
fn starts_in_the_server_folder() {
    let tmux = Holder::Tmux.start("ml-x", "/home/u/mc", "java -jar server.jar nogui");
    assert!(tmux.contains("-c '/home/u/mc'"), "{tmux}");
    let screen = Holder::Screen.start("ml-x", "/home/u/mc", "java -jar server.jar nogui");
    assert!(screen.starts_with("cd '/home/u/mc' &&"), "{screen}");
}

#[test]
fn picks_the_jar_that_is_really_there() {
    let jars = |names: &[&str]| names.iter().map(|one| one.to_string()).collect::<Vec<_>>();
    assert_eq!(pick_jar("paper.jar", &jars(&["server.jar"])), "server.jar");
    assert_eq!(pick_jar("paper.jar", &jars(&["paper.jar", "server.jar"])), "paper.jar");
    assert_eq!(pick_jar("paper.jar", &jars(&["lib.jar", "server.jar"])), "server.jar");
    assert_eq!(pick_jar("x.jar", &jars(&["helper.jar", "purpur-1.21.jar"])), "purpur-1.21.jar");
    assert_eq!(pick_jar("paper.jar", &[]), "paper.jar");
    assert_eq!(pick_jar("", &jars(&["server.jar"])), "server.jar");
}

#[test]
fn picks_a_java_new_enough_when_the_default_is_not() {
    let java = |path: &str, major: u32, source: &str| crate::server::java::JavaRuntime {
        path: path.into(),
        major,
        source: source.into(),
        managed: false,
    };
    let found = vec![java("/usr/bin/java", 17, "PATH default"), java("/opt/25/bin/java", 25, "25"), java("/opt/21/bin/java", 21, "21")];
    assert_eq!(super::fitting_java(&found, 17), None);
    assert_eq!(super::fitting_java(&found, 21).as_deref(), Some("/opt/21/bin/java"));
    assert_eq!(super::fitting_java(&found, 25).as_deref(), Some("/opt/25/bin/java"));
    assert_eq!(super::fitting_java(&found, 26), None);
}

#[test]
fn launches_through_a_login_shell() {
    let line = launch_wrapper("abc.1", "cd x && java -jar 'my server.jar' nogui", false);
    assert!(line.starts_with("bash -lc '"), "{line}");
    assert!(line.contains("/tmp/monolab-ml-abc-1.log"), "{line}");
    assert!(!line.contains("exec "), "{line}");
    assert!(line.contains("my server.jar"), "{line}");
}

#[test]
fn wraps_nasty_names_as_one_word() {
    assert_eq!(quote("my server"), "'my server'");
    assert_eq!(quote("a; rm -rf /"), "'a; rm -rf /'");
    assert_eq!(quote("$(whoami)"), "'$(whoami)'");
    assert_eq!(quote("it's"), "'it'\\''s'");
}

#[test]
fn nonzero_exit_becomes_an_error() {
    let failed = Output { code: 2, stdout: String::new(), stderr: "No such file or directory".into() };
    let message = failed.ok().unwrap_err();
    assert!(message.contains("No such file"), "{message}");
    assert!(message.contains('2'), "{message}");
    let quiet = Output { code: 1, stdout: "still says something".into(), stderr: "   ".into() };
    assert!(quiet.ok().unwrap_err().contains("still"));
}

#[test]
fn reads_a_paper_folder() {
    let seen = read_evidence(
        "@jars\npaper-1.21.8-40.jar\n@pumpkin\n@neoforge\n@forge\n@fabric\n\
             @plugins\nyes\n@mods\n@port\nserver-port=25566\n@log\n\
             [10:00:00 INFO]: Starting minecraft server version 1.21.8\n",
    );
    assert_eq!(seen.core, "Paper");
    assert_eq!(seen.version, "1.21.8");
    assert_eq!(seen.port, 25566);
    assert_eq!(seen.jar, "paper-1.21.8-40.jar");
}

#[test]
fn reads_a_renamed_neoforge_folder() {
    let seen = read_evidence(
        "@jars\n@pumpkin\n@neoforge\n21.1.209\n@forge\n@fabric\n@plugins\n@mods\nyes\n\
             @port\n@log\n",
    );
    assert_eq!(seen.core, "NeoForge");
    assert_eq!(seen.version, "1.21.1");
    assert_eq!(seen.port, 25565);
}

#[test]
fn reads_the_version_paper_writes_down() {
    let seen = read_evidence(
        "@jars\nserver.jar\n@pumpkin\n@neoforge\n@forge\n@fabric\n@plugins\nyes\n@mods\n\
             @port\nserver-port=47820\n\
             @history\n{\"currentVersion\": \"26.3-12-main (MC: 26.3)\"}\n@log\n",
    );
    assert_eq!(seen.core, "Paper");
    assert_eq!(seen.version, "26.3");
    assert_eq!(seen.port, 47820);
}

#[test]
fn a_backup_name_has_nothing_the_shell_would_split() {
    assert_eq!(backup_name(7, "before-upgrade"), "7-before-upgrade.tar.gz");
    assert_eq!(backup_name(7, "Before modpack; import'$(x)"), "7-Before-modpack--import---x-.tar.gz");
    assert_eq!(backup_name(7, "이름 worlds"), "7-이름-worlds.tar.gz");
}

#[test]
fn reads_the_fabric_version_from_its_folders() {
    let seen = read_evidence(
        "@jars\nserver.jar\n@marker\nyes\n@pumpkin\n@neoforge\n@forge\n@fabric\nyes\n@plugins\n@mods\nyes\n\
             @port\nserver-port=25565\n@history\n\n\
             @versions\n.fabric/server/fabric-loader-server-0.20.1-minecraft.jar\n.fabric/server/26.3-server.jar\nversions/1.21.8/\n\
             @log\n[main/INFO]: Java version 25 by Eclipse Adoptium\n",
    );
    assert_eq!(seen.core, "Fabric");
    assert_eq!(seen.version, "26.3");
}

#[test]
fn prefers_the_game_version_over_the_core_build() {
    assert_eq!(version_in_log("[10:00:02 INFO]: This server is running Paper version 1.21.8-40-main (MC: 1.21.8)"), Some("1.21.8".into()));
    assert_eq!(version_in_log("[10:00:00 INFO]: Starting minecraft server version 1.21.8"), Some("1.21.8".into()));
}

#[test]
fn says_it_does_not_know() {
    let seen = read_evidence("@jars\n@pumpkin\n@neoforge\n@forge\n@fabric\n@plugins\n@mods\n@port\n@log\n");
    assert_eq!(seen.core, crate::server::sniff::UNKNOWN);
    assert_eq!(seen.version, "");
}

#[test]
fn keeps_only_the_folders_that_hold_a_server() {
    let seen = read_scan(
            "@@folder paperserver\n@jars\npaper-1.21.8-40.jar\n@marker\nyes\n@pumpkin\n@neoforge\n@forge\n\
             @fabric\n@plugins\nyes\n@mods\n@port\nserver-port=25565\n@log\n\
             @@folder backups\n@jars\n@marker\n@pumpkin\n@neoforge\n@forge\n@fabric\n@plugins\n@mods\n@port\n@log\n\
             @@folder tools\n@jars\nBuildTools.jar\n@marker\n@pumpkin\n@neoforge\n@forge\n@fabric\n@plugins\n@mods\n@port\n@log\n\
             @@folder fabricserver\n@jars\n@marker\nyes\n@pumpkin\n@neoforge\n@forge\n@fabric\nyes\n@plugins\n@mods\nyes\n@port\nserver-port=25566\n@log\n\
             @@folder neo\n@jars\n@marker\n@pumpkin\n@neoforge\n21.1.248\n@forge\n@fabric\n@plugins\n@mods\n@port\n@log\n",
            "/home/ubuntu/server",
        );
    let names: Vec<&str> = seen.iter().map(|one| one.name.as_str()).collect();
    assert_eq!(names, ["paperserver", "fabricserver", "neo"]);
    assert_eq!(seen[0].path, "/home/ubuntu/server/paperserver");
    assert_eq!(seen[0].found.core, "Paper");
    assert_eq!(seen[1].found.core, "Fabric");
    assert_eq!(seen[1].found.port, 25566);
}

#[test]
fn pulls_the_version_out_of_names_and_logs() {
    assert_eq!(version_in_name("paper-1.21.8-40.jar").as_deref(), Some("1.21.8"));
    assert_eq!(version_in_name("fabric-server-mc.1.21.4-loader.0.16.9.jar").as_deref(), Some("1.21.4"));
    assert_eq!(version_in_name("server.jar"), None);
    assert_eq!(version_in_log("[10:00:00 INFO]: Starting minecraft server version 1.21.8").as_deref(), Some("1.21.8"));
    assert_eq!(version_in_log("[INFO] Starting Pumpkin 0.1.0-dev+26.2-26.45").as_deref(), Some("0.1.0-dev+26.2-26.45"));
    assert_eq!(
        version_in_log("23:39:57  INFO Starting Pumpkin 0.2.1+26.3-26.51 Java Minecraft (Protocol 777) | 1.26.51 Bedrock (Protocol 2193)")
            .as_deref(),
        Some("0.2.1+26.3-26.51")
    );
    assert_eq!(version_in_log("just some line"), None);
}

#[test]
fn reads_a_real_ps_line() {
    let line = "   1234 mc       java -Xmx4G -jar paper-1.21.8.jar nogui";
    let (pid, user, command) = split_ps_line(line).unwrap();
    assert_eq!(pid, 1234);
    assert_eq!(user, "mc");
    assert!(command.starts_with("java -Xmx4G"));
    assert!(split_ps_line("").is_none());
    assert!(split_ps_line("PID USER ARGS").is_none());
}

#[test]
fn tells_minecraft_from_other_java() {
    assert!(looks_like_minecraft("java -Xmx4G -jar paper-1.21.8.jar nogui"));
    assert!(looks_like_minecraft("/usr/bin/java @user_jvm_args.txt @libraries/net/neoforged/.../unix_args.txt"));
    assert!(!looks_like_minecraft("java -Des.path.home=/usr/share/elasticsearch org.elasticsearch.bootstrap.Elasticsearch"));
}

#[test]
fn zero_exit_hands_back_stdout() {
    let fine = Output { code: 0, stdout: "ok\n".into(), stderr: String::new() };
    assert_eq!(fine.ok().unwrap(), "ok\n");
}
