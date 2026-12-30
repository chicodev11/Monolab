import { call as __TAURI_INVOKE } from "./bridge";

export const commands = {
	webBindChoices: () => __TAURI_INVOKE<BindChoice[]>("web_bind_choices"),
	setWebHttps: (on: boolean) => __TAURI_INVOKE<WebPanelView>("set_web_https", { on }),
	setWebBind: (bind: string) => __TAURI_INVOKE<WebPanelView>("set_web_bind", { bind }),
	quitApp: () => __TAURI_INVOKE<void>("quit_app"),
	autostartEnabled: () => __TAURI_INVOKE<boolean>("autostart_enabled"),
	setAutostart: (on: boolean) => __TAURI_INVOKE<null>("set_autostart", { on }),
	listInstances: () => __TAURI_INVOKE<InstanceView[]>("list_instances"),
	reorderInstances: (ids: string[]) => __TAURI_INVOKE<null>("reorder_instances", { ids }),
	importInstance: (folder: string, copy: boolean | null) => __TAURI_INVOKE<InstanceView>("import_instance", { folder, copy }),
	importInstanceArchive: (archivePath: string, into: string | null) => __TAURI_INVOKE<InstanceView>("import_instance_archive", { archivePath, into }),
	suggestServerName: () => __TAURI_INVOKE<string>("suggest_server_name"),
	renameInstance: (input: RenameInstanceInput) => __TAURI_INVOKE<InstanceView>("rename_instance", { input }),
	duplicateInstance: (id: string) => __TAURI_INVOKE<InstanceView>("duplicate_instance", { id }),
	makeTestServer: (id: string) => __TAURI_INVOKE<TrialMade>("make_test_server", { id }),
	testServerState: (id: string) => __TAURI_INVOKE<TrialState>("test_server_state", { id }),
	applyTestServer: (id: string, paths: string[], version: boolean) => __TAURI_INVOKE<number>("apply_test_server", { id, paths, version }),
	findCulprit: (id: string) => __TAURI_INVOKE<null>("find_culprit", { id }),
	culpritState: (id: string) => __TAURI_INVOKE<{
	phase: string,
	runs: number,
	left: number,
	total: number,
	culprits: string[],
	note: string,
} | null>("culprit_state", { id }),
	stopCulprit: (id: string) => __TAURI_INVOKE<void>("stop_culprit", { id }),
	trashInstance: (id: string) => __TAURI_INVOKE<null>("trash_instance", { id }),
	listTrashInstances: () => __TAURI_INVOKE<TrashEntry[]>("list_trash_instances"),
	getServersRoot: () => __TAURI_INVOKE<string>("get_servers_root"),
	serversRootFreeBytes: () => __TAURI_INVOKE<number>("servers_root_free_bytes"),
	listClients: () => __TAURI_INVOKE<ClientInstance[]>("list_clients"),
	createClient: (name: string, version: string, loader: string) => __TAURI_INVOKE<ClientInstance>("create_client", { name, version, loader }),
	renameClient: (id: string, name: string) => __TAURI_INVOKE<null>("rename_client", { id, name }),
	deleteClient: (id: string) => __TAURI_INVOKE<null>("delete_client", { id }),
	openClientFolder: (id: string) => __TAURI_INVOKE<null>("open_client_folder", { id }),
	clientContent: (id: string) => __TAURI_INVOKE<ClientContent[]>("client_content", { id }),
	clientContentCards: (id: string) => __TAURI_INVOKE<ClientContentCard[]>("client_content_cards", { id }),
	setClientContentEnabled: (id: string, kind: string, fileName: string, enabled: boolean) => __TAURI_INVOKE<string>("set_client_content_enabled", { id, kind, fileName, enabled }),
	removeClientContent: (id: string, kind: string, fileNames: string[]) => __TAURI_INVOKE<number>("remove_client_content", { id, kind, fileNames }),
	addClientContent: (id: string, kind: string, paths: string[]) => __TAURI_INVOKE<number>("add_client_content", { id, kind, paths }),
	updateClientContent: (id: string, kind: string, fileNames: string[]) => __TAURI_INVOKE<number>("update_client_content", { id, kind, fileNames }),
	openClientContentFolder: (id: string, kind: string) => __TAURI_INVOKE<null>("open_client_content_folder", { id, kind }),
	getClientAccount: () => __TAURI_INVOKE<ClientAccount>("get_client_account"),
	bundledForks: () => __TAURI_INVOKE<Forks>("bundled_forks"),
	setOfflineName: (name: string) => __TAURI_INVOKE<ClientAccount>("set_offline_name", { name }),
	launchClient: (id: string) => __TAURI_INVOKE<null>("launch_client", { id }),
	clientRuns: () => __TAURI_INVOKE<ClientRun[]>("client_runs"),
	stopClient: (id: string) => __TAURI_INVOKE<null>("stop_client", { id }),
	dismissClientRun: (id: string) => __TAURI_INVOKE<void>("dismiss_client_run", { id }),
	nbtOpen: (id: string, path: string) => __TAURI_INVOKE<NbtView>("nbt_open", { id, path }),
	nbtOpenChunk: (session: string, index: number) => __TAURI_INVOKE<NbtView>("nbt_open_chunk", { session, index }),
	nbtAct: (session: string, action: NbtAction, search: string) => __TAURI_INVOKE<NbtView>("nbt_act", { session, action, search }),
	nbtCopy: (session: string, path: NbtStep[], pretty: boolean) => __TAURI_INVOKE<string>("nbt_copy", { session, path, pretty }),
	nbtSave: (id: string, session: string, force: boolean) => __TAURI_INVOKE<NbtView>("nbt_save", { id, session, force }),
	nbtClose: (session: string) => __TAURI_INVOKE<void>("nbt_close", { session }),
	listJavaRuntimes: () => __TAURI_INVOKE<JavaRuntime[]>("list_java_runtimes"),
	enrichAddons: (id: string) => __TAURI_INVOKE<AddonCard[]>("enrich_addons", { id }),
	listJavaProcesses: () => __TAURI_INVOKE<JavaProcess[]>("list_java_processes"),
	killJavaProcess: (pid: number) => __TAURI_INVOKE<null>("kill_java_process", { pid }),
	getServerIcon: (id: string) => __TAURI_INVOKE<string | null>("get_server_icon", { id }),
	setServerIcon: (id: string, source: string) => __TAURI_INVOKE<string>("set_server_icon", { id, source }),
	clearServerIcon: (id: string) => __TAURI_INVOKE<null>("clear_server_icon", { id }),
	listCoreVersions: (core: string, snapshots: boolean | null) => __TAURI_INVOKE<string[]>("list_core_versions", { core, snapshots }),
	listCoreBuilds: (core: string, version: string) => __TAURI_INVOKE<CoreBuild[]>("list_core_builds", { core, version }),
	checkCoreBuild: (id: string) => __TAURI_INVOKE<CoreBuildNews>("check_core_build", { id }),
	webPanelState: () => __TAURI_INVOKE<WebPanelView>("web_panel_state"),
	setWebPanel: (on: boolean, port: number) => __TAURI_INVOKE<WebPanelView>("set_web_panel", { on, port }),
	setWebDirect: (on: boolean) => __TAURI_INVOKE<WebPanelView>("set_web_direct", { on }),
	accountState: () => __TAURI_INVOKE<AccountView>("account_state"),
	accountSignIn: () => __TAURI_INVOKE<SignInResult>("account_sign_in"),
	accountCancelSignIn: () => __TAURI_INVOKE<void>("account_cancel_sign_in"),
	accountCheckHandle: (handle: string) => __TAURI_INVOKE<HandleCheck>("account_check_handle", { handle }),
	accountFinish: (handle: string) => __TAURI_INVOKE<AccountView>("account_finish", { handle }),
	accountSignOut: () => __TAURI_INVOKE<void>("account_sign_out"),
	accountApi: (method: string, path: string, body: string | null) => __TAURI_INVOKE<string>("account_api", { method, path, body }),
	serviceState: () => __TAURI_INVOKE<string | null>("service_state"),
	takePendingInvite: () => __TAURI_INVOKE<string | null>("take_pending_invite"),
	roleCatalog: () => __TAURI_INVOKE<RoleView[]>("role_catalog"),
	saveCustomRole: (id: string, name: string, perms: string[]) => __TAURI_INVOKE<RoleView[]>("save_custom_role", { id, name, perms }),
	deleteCustomRole: (id: string, moveTo: string | null) => __TAURI_INVOKE<RoleView[]>("delete_custom_role", { id, moveTo }),
	monolinkCall: (peer: string, command: string, body: string, team: string) => __TAURI_INVOKE<string>("monolink_call", { peer, command, body, team }),
	monolinkOpen: (peer: string, name: string, team: string, server: string | null) => __TAURI_INVOKE<null>("monolink_open", { peer, name, team, server }),
	monolinkClose: (peer: string, team: string) => __TAURI_INVOKE<null>("monolink_close", { peer, team }),
	monolinkTeamLinks: () => __TAURI_INVOKE<TeamLink[]>("monolink_team_links"),
	teamLog: (server: string, who: string, text: string, refusedOnly: boolean, before: number | null, limit: number) => __TAURI_INVOKE<TeamLogEntry[]>("team_log", { server, who, text, refusedOnly, before, limit }),
	exportTeamLog: (target: string, server: string, who: string, text: string, refusedOnly: boolean) => __TAURI_INVOKE<number>("export_team_log", { target, server, who, text, refusedOnly }),
	clearTeamLog: () => __TAURI_INVOKE<number>("clear_team_log"),
	gitState: (id: string) => __TAURI_INVOKE<GitState>("git_state", { id }),
	gitStart: (id: string) => __TAURI_INVOKE<GitState>("git_start", { id }),
	gitCommit: (id: string, message: string) => __TAURI_INVOKE<boolean>("git_commit", { id, message }),
	gitLog: (id: string, most: number) => __TAURI_INVOKE<GitCommit[]>("git_log", { id, most }),
	gitDiff: (id: string, commit: string | null, path: string | null) => __TAURI_INVOKE<string>("git_diff", { id, commit, path }),
	gitRestore: (id: string, path: string, commit: string | null) => __TAURI_INVOKE<null>("git_restore", { id, path, commit }),
	gitSetRemote: (id: string, url: string) => __TAURI_INVOKE<null>("git_set_remote", { id, url }),
	gitPush: (id: string) => __TAURI_INVOKE<string>("git_push", { id }),
	gitPull: (id: string) => __TAURI_INVOKE<string>("git_pull", { id }),
	devRepos: (id: string) => __TAURI_INVOKE<DevRepo[]>("dev_repos", { id }),
	devRepoAdd: (id: string, url: string) => __TAURI_INVOKE<DevRepo>("dev_repo_add", { id, url }),
	devRepoSet: (repo: string, build: string, command: string, output: string) => __TAURI_INVOKE<DevRepo>("dev_repo_set", { repo, build, command, output }),
	devRepoRemove: (repo: string) => __TAURI_INVOKE<null>("dev_repo_remove", { repo }),
	devRepoBuild: (repo: string) => __TAURI_INVOKE<BuildResult>("dev_repo_build", { repo }),
	monolinkTeamAttach: (team: string, instance: string) => __TAURI_INVOKE<TeamLink[]>("monolink_team_attach", { team, instance }),
	monolinkTeamDetach: (team: string, instance: string) => __TAURI_INVOKE<TeamLink[]>("monolink_team_detach", { team, instance }),
	monolinkTeamAdminOnly: (team: string, instance: string, on: boolean) => __TAURI_INVOKE<TeamLink[]>("monolink_team_admin_only", { team, instance, on }),
	monolinkTeamPersonRole: (team: string, handle: string, role: string) => __TAURI_INVOKE<TeamLink[]>("monolink_team_person_role", { team, handle, role }),
	teamPresence: (id: string) => __TAURI_INVOKE<string[]>("team_presence", { id }),
	monolinkTeamAgents: (team: string, instance: string, on: boolean, people: string[]) => __TAURI_INVOKE<TeamLink[]>("monolink_team_agents", { team, instance, on, people }),
	blockProposals: () => __TAURI_INVOKE<BlockProposal[]>("block_proposals"),
	answerBlockProposal: (id: string, allow: boolean, reply: string) => __TAURI_INVOKE<RollbackResult>("answer_block_proposal", { id, allow, reply }),
	structureShots: () => __TAURI_INVOKE<ShotAsk[]>("structure_shots"),
	answerStructureShot: (id: string, shot: Shot) => __TAURI_INVOKE<void>("answer_structure_shot", { id, shot }),
	teamAgentAsks: () => __TAURI_INVOKE<AgentAsk[]>("team_agent_asks"),
	teamAgentAnswer: (id: string, answer: string) => __TAURI_INVOKE<null>("team_agent_answer", { id, answer }),
	readServerAgentsMd: (id: string) => __TAURI_INVOKE<string>("read_server_agents_md", { id }),
	saveServerAgentsMd: (id: string, content: string) => __TAURI_INVOKE<null>("save_server_agents_md", { id, content }),
	monolinkTeamRoute: (team: string, host: string) => __TAURI_INVOKE<string>("monolink_team_route", { team, host }),
	listWebAccounts: () => __TAURI_INVOKE<WebAccountView[]>("list_web_accounts"),
	saveWebAccount: (name: string, password: string, role: string, servers: string[]) => __TAURI_INVOKE<null>("save_web_account", { name, password, role, servers }),
	deleteWebAccount: (name: string) => __TAURI_INVOKE<null>("delete_web_account", { name }),
	setServerIconUpload: (id: string, name: string, data: string) => __TAURI_INVOKE<string>("set_server_icon_upload", { id, name, data }),
	addAddonUpload: (id: string, files: UploadFile[]) => __TAURI_INVOKE<AddonAddResult>("add_addon_upload", { id, files }),
	stashUpload: (name: string, data: string) => __TAURI_INVOKE<string>("stash_upload", { name, data }),
	itemNames: (version: string, ids: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("item_names", { version, ids }),
	enchantmentNames: (version: string, ids: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("enchantment_names", { version, ids }),
	serverCommands: (id: string) => __TAURI_INVOKE<CommandBook>("server_commands", { id }),
	listRemoteJavas: (id: string) => __TAURI_INVOKE<JavaRuntime[]>("list_remote_javas", { id }),
	createBackup: (id: string, note: string, worldsOnly: boolean, paths: string[]) => __TAURI_INVOKE<BackupFile>("create_backup", { id, note, worldsOnly, paths }),
	listBackups: (id: string) => __TAURI_INVOKE<BackupFile[]>("list_backups", { id }),
	restoreBackup: (id: string, fileName: string) => __TAURI_INVOKE<{
	fileName: string,
	sizeMib: number | null,
	createdAt: number,
	note: string,
	worldsOnly: boolean,
	wholeMib?: number | null,
} | null>("restore_backup", { id, fileName }),
	backupContents: (id: string, fileName: string) => __TAURI_INVOKE<BackupContents>("backup_contents", { id, fileName }),
	cancelTask: (kind: string, serverId: string) => __TAURI_INVOKE<boolean>("cancel_task", { kind, serverId }),
	playerInfo: (id: string, uuid: string, name: string) => __TAURI_INVOKE<PlayerInfo>("player_info", { id, uuid, name }),
	playerAdvancements: (id: string) => __TAURI_INVOKE<GameAdvancement[]>("player_advancements", { id }),
	playerRanks: (id: string) => __TAURI_INVOKE<PlayerRank[]>("player_ranks", { id }),
	listPlayerSaves: (id: string, uuid: string) => __TAURI_INVOKE<PlayerSave[]>("list_player_saves", { id, uuid }),
	readPlayerSave: (id: string, uuid: string, source: string, fileName: string) => __TAURI_INVOKE<PlayerSnapshot>("read_player_save", { id, uuid, source, fileName }),
	restorePlayerSave: (id: string, uuid: string, source: string, fileName: string, parts: PlayerParts) => __TAURI_INVOKE<null>("restore_player_save", { id, uuid, source, fileName, parts }),
	changePlayerAdvancements: (id: string, change: AdvancementChange) => __TAURI_INVOKE<null>("change_player_advancements", { id, change }),
	blockLog: (id: string, day: string, player: string, world: string) => __TAURI_INVOKE<BlockLogPage>("block_log", { id, day, player, world }),
	blockFilm: (id: string, world: string, area: [number, number, number, number, number, number], days: string[]) => __TAURI_INVOKE<BlockLogPage>("block_film", { id, world, area, days }),
	miningReport: (id: string, days: number) => __TAURI_INVOKE<MiningReport>("mining_report", { id, days }),
	itemLog: (id: string, day: string, player: string) => __TAURI_INVOKE<ItemLogPage>("item_log", { id, day, player }),
	startBlockEdit: (id: string, ask: BlockEditAsk) => __TAURI_INVOKE<number>("start_block_edit", { id, ask }),
	startBlockRollback: (id: string, ask: RollbackAsk, preview: boolean) => __TAURI_INVOKE<number>("start_block_rollback", { id, ask, preview }),
	undoBlockRollback: (id: string, job: string) => __TAURI_INVOKE<number>("undo_block_rollback", { id, job }),
	blockRollbackState: (id: string, nonce: number) => __TAURI_INVOKE<{
	nonce?: number,
	step?: string,
	done?: number,
	total?: number,
	error?: string,
	result?: RollbackResult | null,
} | null>("block_rollback_state", { id, nonce }),
	blockRollbacks: (id: string) => __TAURI_INVOKE<RollbackJob[]>("block_rollbacks", { id }),
	blockBox: (id: string, area: BlockArea, extra: string[]) => __TAURI_INVOKE<BlockBox>("block_box", { id, area, extra }),
	filledGaps: (id: string, world: string, gaps: ([number, number, number])[]) => __TAURI_INVOKE<([number, number])[]>("filled_gaps", { id, world, gaps }),
	changedChunks: (id: string, world: string, chunks: ([number, number])[]) => __TAURI_INVOKE<([number, number])[] | null>("changed_chunks", { id, world, chunks }),
	watchSight: (id: string, world: string, from: [number, number], to: [number, number]) => __TAURI_INVOKE<null>("watch_sight", { id, world, from, to }),
	watchWorld: (id: string, eyes: string, since: number | null) => __TAURI_INVOKE<{
	at: number | null,
	players: WatchPlayer[],
	blocks: WatchBlock[],
	times: { [key in string]: number | null },
	things: WatchThing[],
	chats: WatchChat[],
	storms: string[],
	views: WatchView[],
	sounds: WatchSound[],
	fresh: WatchChunk[],
} | null>("watch_world", { id, eyes, since }),
	playerMoves: (id: string, world: string, days: string[], window: MoveWindow) => __TAURI_INVOKE<PlayerMove[]>("player_moves", { id, world, days, window }),
	blockSkins: (id: string, names: string[]) => __TAURI_INVOKE<BlockSkins>("block_skins", { id, names }),
	playerSkins: (id: string, names: string[]) => __TAURI_INVOKE<PlayerSkin[]>("player_skins", { id, names }),
	armorSkins: (id: string, keys: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("armor_skins", { id, keys }),
	mobSkins: (id: string, kinds: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("mob_skins", { id, kinds }),
	modMobs: (id: string, kinds: string[]) => __TAURI_INVOKE<{ [key in string]: ModMob }>("mod_mobs", { id, kinds }),
	proxyNetwork: (id: string) => __TAURI_INVOKE<ProxyNetwork>("proxy_network", { id }),
	linkProxy: (id: string, servers: string[], first: string) => __TAURI_INVOKE<string[]>("link_proxy", { id, servers, first }),
	backupEntryText: (id: string, fileName: string, path: string) => __TAURI_INVOKE<string | null>("backup_entry_text", { id, fileName, path }),
	restoreBackupPaths: (id: string, fileName: string, paths: string[]) => __TAURI_INVOKE<{
	fileName: string,
	sizeMib: number | null,
	createdAt: number,
	note: string,
	worldsOnly: boolean,
	wholeMib?: number | null,
} | null>("restore_backup_paths", { id, fileName, paths }),
	deleteBackup: (id: string, fileName: string) => __TAURI_INVOKE<null>("delete_backup", { id, fileName }),
	requiredJava: (id: string) => __TAURI_INVOKE<number>("required_java", { id }),
	downloadJava: (major: number) => __TAURI_INVOKE<JavaRuntime>("download_java", { major }),
	removeJavaRuntime: (path: string) => __TAURI_INVOKE<string>("remove_java_runtime", { path }),
	itemIcons: (version: string, ids: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("item_icons", { version, ids }),
	serverItemIcons: (id: string, ids: string[]) => __TAURI_INVOKE<ItemPictures>("server_item_icons", { id, ids }),
	serverItemIds: (id: string) => __TAURI_INVOKE<string[]>("server_item_ids", { id }),
	serverBlockIds: (id: string) => __TAURI_INVOKE<string[]>("server_block_ids", { id }),
	blockProps: (id: string, block: string) => __TAURI_INVOKE<BlockProp[]>("block_props", { id, block }),
	itemIds: (version: string) => __TAURI_INVOKE<string[]>("item_ids", { version }),
	blockIds: (version: string) => __TAURI_INVOKE<string[]>("block_ids", { version }),
	gameFiles: (version: string, paths: string[]) => __TAURI_INVOKE<GameFiles>("game_files", { version, paths }),
	gameSounds: (version: string, ids: string[]) => __TAURI_INVOKE<{ [key in string]: GameSound[] }>("game_sounds", { version, ids }),
	studioAssets: (id: string) => __TAURI_INVOKE<StudioAssets>("studio_assets", { id }),
	downloadStudioAssets: (id: string) => __TAURI_INVOKE<StudioAssets>("download_studio_assets", { id }),
	listTasks: () => __TAURI_INVOKE<Task[]>("list_tasks"),
	saveTask: (task: Task) => __TAURI_INVOKE<Task[]>("save_task", { task }),
	deleteTask: (id: string) => __TAURI_INVOKE<Task[]>("delete_task", { id }),
	runTaskNow: (id: string) => __TAURI_INVOKE<string>("run_task_now", { id }),
	getAppSettings: () => __TAURI_INVOKE<AppSettings>("get_app_settings"),
	checkBetaUpdate: () => __TAURI_INVOKE<string | null>("check_beta_update"),
	installBetaUpdate: () => __TAURI_INVOKE<null>("install_beta_update"),
	pendingCrash: () => __TAURI_INVOKE<{
	kind: string,
	message: string,
	detail: string,
	version: string,
	os: string,
	at: number,
} | null>("pending_crash"),
	answerCrash: (send: boolean) => __TAURI_INVOKE<null>("answer_crash", { send }),
	saveUiCrash: (message: string, detail: string) => __TAURI_INVOKE<void>("save_ui_crash", { message, detail }),
	curseforgeKeySet: () => __TAURI_INVOKE<boolean>("curseforge_key_set"),
	setCurseforgeKey: (key: string) => __TAURI_INVOKE<boolean>("set_curseforge_key", { key }),
	searchFtbPacks: (query: string) => __TAURI_INVOKE<CatalogHit[]>("search_ftb_packs", { query }),
	downloadCurseforgePack: (project: string) => __TAURI_INVOKE<string>("download_curseforge_pack", { project }),
	fetchCurseforgeMods: (id: string, path: string) => __TAURI_INVOKE<FetchedMods>("fetch_curseforge_mods", { id, path }),
	previewSettingsImport: (source: string) => __TAURI_INVOKE<SettingsImportPreview>("preview_settings_import", { source }),
	discordPresenceAvailable: () => __TAURI_INVOKE<boolean>("discord_presence_available"),
	setDiscordPresence: (presence: {
	details: string,
	state: string,
	startedAt: number | null,
} | null) => __TAURI_INVOKE<void>("set_discord_presence", { presence }),
	setAppSettings: (settings: AppSettings) => __TAURI_INVOKE<AppSettings>("set_app_settings", { settings }),
	setServersRoot: (folder: string) => __TAURI_INVOKE<string>("set_servers_root", { folder }),
	resetServersRoot: () => __TAURI_INVOKE<string>("reset_servers_root"),
	restoreTrashInstance: (id: string) => __TAURI_INVOKE<InstanceView>("restore_trash_instance", { id }),
	purgeTrashInstance: (id: string) => __TAURI_INVOKE<TrashEntry[]>("purge_trash_instance", { id }),
	emptyTrash: () => __TAURI_INVOKE<number>("empty_trash"),
	storageUse: () => __TAURI_INVOKE<StorageUse>("storage_use"),
	clearStorageCache: (server: string | null) => __TAURI_INVOKE<number>("clear_storage_cache", { server }),
	createInstance: (input: CreateInstanceInput) => __TAURI_INVOKE<InstanceView>("create_instance", { input }),
	createInstanceFromJar: (jarPath: string) => __TAURI_INVOKE<InstanceView>("create_instance_from_jar", { jarPath }),
	cancelCreateDownload: (operationId: string) => __TAURI_INVOKE<null>("cancel_create_download", { operationId }),
	updateLaunchSettings: (input: LaunchSettingsInput) => __TAURI_INVOKE<InstanceView>("update_launch_settings", { input }),
	setCustomCommand: (id: string, command: string) => __TAURI_INVOKE<null>("set_custom_command", { id, command }),
	setStartScript: (id: string, script: string) => __TAURI_INVOKE<null>("set_start_script", { id, script }),
	startTarget: (id: string) => __TAURI_INVOKE<string>("start_target", { id }),
	listStartScripts: (id: string) => __TAURI_INVOKE<string[]>("list_start_scripts", { id }),
	openServerFolder: (id: string, inside: string | null) => __TAURI_INVOKE<null>("open_server_folder", { id, inside }),
	appVersion: () => __TAURI_INVOKE<string>("app_version"),
	openNotices: () => __TAURI_INVOKE<null>("open_notices"),
	startInstance: (id: string) => __TAURI_INVOKE<null>("start_instance", { id }),
	restartInstance: (id: string) => __TAURI_INVOKE<null>("restart_instance", { id }),
	stopInstance: (id: string) => __TAURI_INVOKE<null>("stop_instance", { id }),
	forceStopInstance: (id: string) => __TAURI_INVOKE<null>("force_stop_instance", { id }),
	stopServersForUpdate: (version: string) => __TAURI_INVOKE<number>("stop_servers_for_update", { version }),
	serversStoppedByUpdate: (version: string) => __TAURI_INVOKE<string[]>("servers_stopped_by_update", { version }),
	appReleases: () => __TAURI_INVOKE<AppRelease[]>("app_releases"),
	setServerGroup: (id: string, group: string) => __TAURI_INVOKE<InstanceView>("set_server_group", { id, group }),
	renameServerGroup: (from: string, to: string) => __TAURI_INVOKE<number>("rename_server_group", { from, to }),
	pluginIntegrations: (id: string) => __TAURI_INVOKE<Integrations>("plugin_integrations", { id }),
	luckpermsData: (id: string) => __TAURI_INVOKE<LuckPermsData>("luckperms_data", { id }),
	addonConfig: (id: string) => __TAURI_INVOKE<AddonSwitch[]>("addon_config", { id }),
	setAddonConfig: (id: string, key: string, on: boolean) => __TAURI_INVOKE<null>("set_addon_config", { id, key, on }),
	processDetails: (id: string) => __TAURI_INVOKE<{
	cores: (number | null)[],
	diskReadKib: number | null,
	diskWriteKib: number | null,
	processes: number,
	runSeconds: number,
	systemMemoryUsedMib: number,
	systemMemoryTotalMib: number,
	swapUsedMib: number,
	swapTotalMib: number,
} | null>("process_details", { id }),
	viewServerFile: (id: string, path: string) => __TAURI_INVOKE<FileView>("view_server_file", { id, path }),
	browseTrashFiles: (id: string, path: string, offset: number | null) => __TAURI_INVOKE<BrowsePage>("browse_trash_files", { id, path, offset }),
	viewTrashFile: (id: string, path: string) => __TAURI_INVOKE<FileView>("view_trash_file", { id, path }),
	serverDatabases: (id: string) => __TAURI_INVOKE<ServerDb[]>("server_databases", { id }),
	dbHosts: () => __TAURI_INVOKE<DbHostView[]>("db_hosts"),
	saveDbHost: (input: DbHostInput) => __TAURI_INVOKE<string>("save_db_host", { input }),
	checkDbHost: (id: string) => __TAURI_INVOKE<string>("check_db_host", { id }),
	deleteDbHost: (id: string) => __TAURI_INVOKE<null>("delete_db_host", { id }),
	createServerDatabase: (id: string, host: string, name: string) => __TAURI_INVOKE<ServerDb>("create_server_database", { id, host, name }),
	linkServerDatabase: (id: string, input: DbLinkInput) => __TAURI_INVOKE<ServerDb>("link_server_database", { id, input }),
	serverDatabasePassword: (id: string, db: string) => __TAURI_INVOKE<string>("server_database_password", { id, db }),
	rotateServerDatabasePassword: (id: string, db: string) => __TAURI_INVOKE<null>("rotate_server_database_password", { id, db }),
	deleteServerDatabase: (id: string, db: string) => __TAURI_INVOKE<null>("delete_server_database", { id, db }),
	orphanDatabases: () => __TAURI_INVOKE<ServerDb[]>("orphan_databases"),
	deleteOrphanDatabase: (db: string) => __TAURI_INVOKE<null>("delete_orphan_database", { db }),
	dbPluginTargets: (id: string) => __TAURI_INVOKE<string[]>("db_plugin_targets", { id }),
	fillPluginDatabase: (id: string, db: string, plugin: string) => __TAURI_INVOKE<null>("fill_plugin_database", { id, db, plugin }),
	databaseTables: (id: string, db: string) => __TAURI_INVOKE<string[]>("database_tables", { id, db }),
	databaseRows: (id: string, db: string, table: string, offset: number) => __TAURI_INVOKE<TablePage>("database_rows", { id, db, table, offset }),
	serverSqliteFiles: (id: string) => __TAURI_INVOKE<SqliteScan>("server_sqlite_files", { id }),
	sqliteTables: (id: string, path: string) => __TAURI_INVOKE<string[]>("sqlite_tables", { id, path }),
	sqliteRows: (id: string, path: string, table: string, offset: number) => __TAURI_INVOKE<TablePage>("sqlite_rows", { id, path, table, offset }),
	marketInstalled: (id: string) => __TAURI_INVOKE<MarketInstall[]>("market_installed", { id }),
	installMarketPlugin: (id: string, project: string) => __TAURI_INVOKE<string>("install_market_plugin", { id, project }),
	marketProjectDetail: (project: string) => __TAURI_INVOKE<ProjectDetail>("market_project_detail", { project }),
	marketUpdates: (id: string) => __TAURI_INVOKE<MarketUpdate[]>("market_updates", { id }),
	installAppVersion: (version: string) => __TAURI_INVOKE<null>("install_app_version", { version }),
	setStartWithApp: (id: string, on: boolean) => __TAURI_INVOKE<null>("set_start_with_app", { id, on }),
	setCrashRestart: (id: string, on: boolean) => __TAURI_INVOKE<null>("set_crash_restart", { id, on }),
	sendConsoleCommand: (id: string, command: string) => __TAURI_INVOKE<null>("send_console_command", { id, command }),
	getConsoleLogs: (id: string) => __TAURI_INVOKE<ServerLogEvent_Serialize[]>("get_console_logs", { id }),
	listLogEntries: (id: string, query: string, level: string, fileName: string) => __TAURI_INVOKE<ParsedLogEntry[]>("list_log_entries", { id, query, level, fileName }),
	listAuditEntries: (id: string) => __TAURI_INVOKE<AuditEntry[]>("list_audit_entries", { id }),
	readServerProperties: (id: string) => __TAURI_INVOKE<PropertyInfo[]>("read_server_properties", { id }),
	saveServerProperties: (id: string, properties: PropertyEntry[]) => __TAURI_INVOKE<null>("save_server_properties", { id, properties }),
	browseServerFiles: (id: string, path: string, offset: number | null, limit: number | null) => __TAURI_INVOKE<BrowsePage>("browse_server_files", { id, path, offset, limit }),
	renameServerPath: (id: string, path: string, newName: string) => __TAURI_INVOKE<string>("rename_server_path", { id, path, newName }),
	moveServerPath: (id: string, path: string, to: string) => __TAURI_INVOKE<string>("move_server_path", { id, path, to }),
	trashServerPath: (id: string, path: string) => __TAURI_INVOKE<null>("trash_server_path", { id, path }),
	listServerTrash: (id: string) => __TAURI_INVOKE<TrashFile[]>("list_server_trash", { id }),
	restoreServerTrash: (id: string, stored: string) => __TAURI_INVOKE<string>("restore_server_trash", { id, stored }),
	deleteServerTrash: (id: string, stored: string) => __TAURI_INVOKE<null>("delete_server_trash", { id, stored }),
	emptyServerTrash: (id: string) => __TAURI_INVOKE<number>("empty_server_trash", { id }),
	createServerFolder: (id: string, path: string, name: string) => __TAURI_INVOKE<string>("create_server_folder", { id, path, name }),
	createServerFile: (id: string, path: string, name: string) => __TAURI_INVOKE<string>("create_server_file", { id, path, name }),
	addServerFiles: (id: string, path: string, sources: string[], merge: boolean) => __TAURI_INVOKE<number>("add_server_files", { id, path, sources, merge }),
	addServerFolders: (id: string, path: string, sources: string[], merge: boolean) => __TAURI_INVOKE<number>("add_server_folders", { id, path, sources, merge }),
	foldersInTheWay: (id: string, path: string, sources: string[]) => __TAURI_INVOKE<string[]>("folders_in_the_way", { id, path, sources }),
	addServerUploads: (id: string, path: string, uploads: string[]) => __TAURI_INVOKE<number>("add_server_uploads", { id, path, uploads }),
	zipServerPaths: (id: string, paths: string[], name: string) => __TAURI_INVOKE<string>("zip_server_paths", { id, paths, name }),
	unzipServerPath: (id: string, path: string) => __TAURI_INVOKE<string>("unzip_server_path", { id, path }),
	readServerFileDownload: (id: string, path: string) => __TAURI_INVOKE<Handed>("read_server_file_download", { id, path }),
	copyServerFileOut: (id: string, path: string, to: string) => __TAURI_INVOKE<null>("copy_server_file_out", { id, path, to }),
	readEditableFile: (id: string, path: string) => __TAURI_INVOKE<string>("read_editable_file", { id, path }),
	readServerImage: (id: string, path: string) => __TAURI_INVOKE<string>("read_server_image", { id, path }),
	readTextureAnimation: (id: string, path: string) => __TAURI_INVOKE<{
	frametime: number,
	interpolate: boolean,
	width: number,
	height: number,
	frames: TextureFrame[],
} | null>("read_texture_animation", { id, path }),
	saveEditableFile: (id: string, path: string, content: string, expectHash: string | null) => __TAURI_INVOKE<null>("save_editable_file", { id, path, content, expectHash }),
	listWorlds: (id: string) => __TAURI_INVOKE<WorldEntry[]>("list_worlds", { id }),
	getResourceSnapshot: (id: string) => __TAURI_INVOKE<ResourceSnapshot>("get_resource_snapshot", { id }),
	systemMemoryMib: () => __TAURI_INVOKE<number>("system_memory_mib"),
	getTpsSnapshot: (id: string) => __TAURI_INVOKE<{
	tps: number | null,
	mspt: number | null,
	updatedAt: number,
	heapMib: number | null,
} | null>("get_tps_snapshot", { id }),
	addonStatus: (id: string) => __TAURI_INVOKE<AddonStatus>("addon_status", { id }),
	installAddon: (id: string) => __TAURI_INVOKE<AddonStatus>("install_addon", { id }),
	pumpkinAddonAllowed: (id: string) => __TAURI_INVOKE<boolean | null>("pumpkin_addon_allowed", { id }),
	setPumpkinAddonAllowed: (id: string, allow: boolean) => __TAURI_INVOKE<null>("set_pumpkin_addon_allowed", { id, allow }),
	pumpkinRefusedPermissions: (id: string, plugin: string) => __TAURI_INVOKE<string[]>("pumpkin_refused_permissions", { id, plugin }),
	allowPumpkinPlugin: (id: string, plugin: string, permissions: string[]) => __TAURI_INVOKE<null>("allow_pumpkin_plugin", { id, plugin, permissions }),
	addAddonFiles: (id: string, paths: string[]) => __TAURI_INVOKE<AddonAddResult>("add_addon_files", { id, paths }),
	removeAddon: (id: string) => __TAURI_INVOKE<AddonStatus>("remove_addon", { id }),
	renderMapTile: (id: string, realm: string | null, z: number, tx: number, ty: number, night: boolean | null) => __TAURI_INVOKE<string>("render_map_tile", { id, realm, z, tx, ty, night }),
	worldMapBounds: (id: string, realm: string | null) => __TAURI_INVOKE<[number, number, number, number]>("world_map_bounds", { id, realm }),
	surfaceRegions: (id: string, world: string, past: string) => __TAURI_INVOKE<([number, number])[]>("surface_regions", { id, world, past }),
	surfaceTile: (id: string, world: string, rx: number, rz: number, step: number, past: string) => __TAURI_INVOKE<{
	step: number,
	heights: string,
	colors: string,
} | null>("surface_tile", { id, world, rx, rz, step, past }),
	pastPoints: (id: string, world: string) => __TAURI_INVOKE<PastPoint[]>("past_points", { id, world }),
	pastDays: (id: string, world: string) => __TAURI_INVOKE<string[]>("past_days", { id, world }),
	pastKnown: (id: string, world: string, past: string) => __TAURI_INVOKE<([number, number])[] | null>("past_known", { id, world, past }),
	driveServers: () => __TAURI_INVOKE<DriveServer[]>("drive_servers"),
	setDriveAllowed: (id: string, on: boolean) => __TAURI_INVOKE<null>("set_drive_allowed", { id, on }),
	driveStart: (id: string, uuid: string) => __TAURI_INVOKE<null>("drive_start", { id, uuid }),
	driveSend: (id: string, uuid: string, input: DriveInput) => __TAURI_INVOKE<boolean>("drive_send", { id, uuid, input }),
	driveStop: (id: string) => __TAURI_INVOKE<null>("drive_stop", { id }),
	terrainState: (id: string) => __TAURI_INVOKE<TerrainState>("terrain_state", { id }),
	setTerrainRecord: (id: string, on: boolean) => __TAURI_INVOKE<TerrainState>("set_terrain_record", { id, on }),
	clearTerrainRecord: (id: string) => __TAURI_INVOKE<TerrainState>("clear_terrain_record", { id }),
	savedThings: (id: string, area: ThingArea) => __TAURI_INVOKE<SavedThing[]>("saved_things", { id, area }),
	findBlocks: (id: string, area: ThingArea, high: number, names: string[]) => __TAURI_INVOKE<FoundBlocks>("find_blocks", { id, area, high, names }),
	clips: (id: string) => __TAURI_INVOKE<ClipList_Serialize>("clips", { id }),
	clip: (id: string, clip: string) => __TAURI_INVOKE<Clip>("clip", { id, clip }),
	setClipsOn: (id: string, on: boolean) => __TAURI_INVOKE<ClipList_Serialize>("set_clips_on", { id, on }),
	removeClip: (id: string, clip: string) => __TAURI_INVOKE<ClipList_Serialize>("remove_clip", { id, clip }),
	mapPacks: (id: string) => __TAURI_INVOKE<MapPack[]>("map_packs", { id }),
	setMapPacks: (id: string, on: string[]) => __TAURI_INVOKE<MapPack[]>("set_map_packs", { id, on }),
	addMapPacks: (id: string, paths: string[]) => __TAURI_INVOKE<MapPack[]>("add_map_packs", { id, paths }),
	removeMapPack: (id: string, pack: string) => __TAURI_INVOKE<MapPack[]>("remove_map_pack", { id, pack }),
	allowExtension: (id: string, pack: string, print: string, permissions: string[]) => __TAURI_INVOKE<MapPack[]>("allow_extension", { id, pack, print, permissions }),
	runExtension: (id: string, pack: string, language: string, players: ExtPlayer[]) => __TAURI_INVOKE<ExtDrawing>("run_extension", { id, pack, language, players }),
	mapChanges: (id: string, realm: string | null) => __TAURI_INVOKE<([number, number])[]>("map_changes", { id, realm }),
	listEventDays: (id: string) => __TAURI_INVOKE<string[]>("list_event_days", { id }),
	perfHistory: (id: string, day: string) => __TAURI_INVOKE<GameEvent_Serialize[]>("perf_history", { id, day }),
	readLive: (id: string) => __TAURI_INVOKE<{
	at: number,
	tps?: number | null,
	mspt?: number | null,
	memoryMib?: number | null,
	maxMemoryMib?: number | null,
	chunks?: number | null,
	entities?: number | null,
	entityKinds: EntityKind[],
	hotspots: Hotspot_Serialize[],
	worlds: LiveWorld[],
	players: LivePlayer_Serialize[],
	jvm?: JvmLive | null,
} | null>("read_live", { id }),
	readNet: (id: string) => __TAURI_INVOKE<{
	state: NetState,
	troubles: NetTrouble[],
	computer: NetSpeed | null,
} | null>("read_net", { id }),
	readLoadedChunks: (id: string) => __TAURI_INVOKE<{
	at: number | null,
	worlds: LoadedWorld[],
} | null>("read_loaded_chunks", { id }),
	mapSurfaceHeight: (id: string, realm: string | null, x: number, z: number) => __TAURI_INVOKE<number | null>("map_surface_height", { id, realm, x, z }),
	diskUsage: (id: string) => __TAURI_INVOKE<DiskReport>("disk_usage", { id }),
	cleanDisk: (id: string, kind: string) => __TAURI_INVOKE<number>("clean_disk", { id, kind }),
	pregenStatus: (id: string) => __TAURI_INVOKE<PregenStatus>("pregen_status", { id }),
	pregenProgress: (id: string) => __TAURI_INVOKE<{
	world: string,
	state: string,
	percent: number | null,
	chunks: number,
	eta: string,
	rate: number | null,
	at: number,
	current: [number, number] | null,
	area: PregenArea | null,
} | null>("pregen_progress", { id }),
	pregenRun: (id: string, action: string, world: string, x: number, z: number, radius: number, radiusZ: number, shape: string) => __TAURI_INVOKE<null>("pregen_run", { id, action, world, x, z, radius, radiusZ, shape }),
	mapWebState: (id: string) => __TAURI_INVOKE<MapWebView>("map_web_state", { id }),
	mapWebSet: (id: string, enabled: boolean, port: number, secret: boolean, players: boolean, renew: boolean, labels: { [key in string]: string }) => __TAURI_INVOKE<MapWebView>("map_web_set", { id, enabled, port, secret, players, renew, labels }),
	publicAddress: () => __TAURI_INVOKE<string>("public_address"),
	mapWebProbe: (host: string, port: number) => __TAURI_INVOKE<boolean>("map_web_probe", { host, port }),
	countTab: (tab: string) => __TAURI_INVOKE<void>("count_tab", { tab }),
	chunkStats: (id: string, realm: string, metric: string, rx: number, rz: number) => __TAURI_INVOKE<(number | null)[] | null>("chunk_stats", { id, realm, metric, rx, rz }),
	listRuns: (id: string) => __TAURI_INVOKE<RunEntry[]>("list_runs", { id }),
	serverMemo: (id: string) => __TAURI_INVOKE<string>("server_memo", { id }),
	setServerMemo: (id: string, memo: string, expectHash: string | null) => __TAURI_INVOKE<string>("set_server_memo", { id, memo, expectHash }),
	rewindScan: (id: string) => __TAURI_INVOKE<number>("rewind_scan", { id }),
	rewindList: (id: string, path: string | null, limit: number) => __TAURI_INVOKE<RewindEntry_Serialize[]>("rewind_list", { id, path, limit }),
	rewindVersions: (id: string, entry: string) => __TAURI_INVOKE<RewindVersions>("rewind_versions", { id, entry }),
	rewindRestore: (id: string, entry: string, side: string) => __TAURI_INVOKE<RewindEntry_Serialize>("rewind_restore", { id, entry, side }),
	rewindEnabled: (id: string) => __TAURI_INVOKE<boolean>("rewind_enabled", { id }),
	setRewindEnabled: (id: string, on: boolean) => __TAURI_INVOKE<null>("set_rewind_enabled", { id, on }),
	createWebInvite: (id: string, role: string) => __TAURI_INVOKE<InviteLink>("create_web_invite", { id, role }),
	listWebInvites: (id: string) => __TAURI_INVOKE<Invite[]>("list_web_invites", { id }),
	revokeWebInvite: (invite: string) => __TAURI_INVOKE<null>("revoke_web_invite", { invite }),
	serverPeople: (id: string) => __TAURI_INVOKE<ServerPerson[]>("server_people", { id }),
	removeServerAccess: (id: string, name: string) => __TAURI_INVOKE<null>("remove_server_access", { id, name }),
	addMemoImage: (id: string, extension: string, data: string) => __TAURI_INVOKE<string>("add_memo_image", { id, extension, data }),
	memoImage: (id: string, name: string) => __TAURI_INVOKE<string>("memo_image", { id, name }),
	deleteMemoImage: (id: string, name: string) => __TAURI_INVOKE<null>("delete_memo_image", { id, name }),
	trimChunks: (id: string, realm: string, maxMinutes: number, keepRadius: number, apply: boolean, area: number[] | null) => __TAURI_INVOKE<TrimReport>("trim_chunks", { id, realm, maxMinutes, keepRadius, apply, area }),
	diagnoseLag: (id: string) => __TAURI_INVOKE<LagDiagnosis>("diagnose_lag", { id }),
	getServerPing: (id: string) => __TAURI_INVOKE<PingSnapshot>("get_server_ping", { id }),
	listPlayers: (id: string) => __TAURI_INVOKE<PlayerEntry[]>("list_players", { id }),
	listPlayerActivity: (id: string) => __TAURI_INVOKE<PlayerActivityEntry[]>("list_player_activity", { id }),
	playerTimes: (id: string) => __TAURI_INVOKE<PlayerTimes[]>("player_times", { id }),
	togglePlayerAccess: (input: PlayerAccessInput) => __TAURI_INVOKE<PlayerAccessResult>("toggle_player_access", { input }),
	conductOf: (id: string) => __TAURI_INVOKE<Conduct>("conduct_of", { id }),
	notePlayer: (id: string, name: string, uuid: string, kind: string, reason: string) => __TAURI_INVOKE<null>("note_player", { id, name, uuid, kind, reason }),
	removeConduct: (id: string, mark: string) => __TAURI_INVOKE<null>("remove_conduct", { id, mark }),
	settleReport: (id: string, report: string, on: boolean) => __TAURI_INVOKE<null>("settle_report", { id, report, on }),
	clearAlerts: (id: string) => __TAURI_INVOKE<null>("clear_alerts", { id }),
	watchConduct: (id: string, on: boolean) => __TAURI_INVOKE<null>("watch_conduct", { id, on }),
	sharedLists: () => __TAURI_INVOKE<SharedLists>("shared_lists"),
	setSharedList: (kind: string, ids: string[]) => __TAURI_INVOKE<SharedLists>("set_shared_list", { kind, ids }),
	installModrinth: (id: string, projectId: string, projectType: string, versionId: string | null) => __TAURI_INVOKE<null>("install_modrinth", { id, projectId, projectType, versionId }),
	webhookInfo: () => __TAURI_INVOKE<WebhookInfo>("webhook_info"),
	setWebhook: (url: string | null, events: string[], servers: string[]) => __TAURI_INVOKE<WebhookInfo>("set_webhook", { url, events, servers }),
	testWebhook: () => __TAURI_INVOKE<null>("test_webhook"),
	studioAssetList: (id: string) => __TAURI_INVOKE<StudioAssetList>("studio_asset_list", { id }),
	studioAssetAdd: (id: string, folder: string, file: string, data: string) => __TAURI_INVOKE<PackInfo>("studio_asset_add", { id, folder, file, data }),
	studioAssetRemove: (id: string, folder: string, file: string) => __TAURI_INVOKE<PackInfo>("studio_asset_remove", { id, folder, file }),
	studioAssetImage: (id: string, file: string) => __TAURI_INVOKE<string>("studio_asset_image", { id, file }),
	studioPackBuild: (id: string) => __TAURI_INVOKE<PackInfo>("studio_pack_build", { id }),
	studioPackSending: (id: string, sending: Sending) => __TAURI_INVOKE<PackInfo>("studio_pack_sending", { id, sending }),
	studioExpansions: (id: string) => __TAURI_INVOKE<StudioExpansion[]>("studio_expansions", { id }),
	studioBundleExport: (id: string, name: string, resources: StudioRef[], includeAssets: boolean, path: string) => __TAURI_INVOKE<StudioBundleInfo>("studio_bundle_export", { id, name, resources, includeAssets, path }),
	studioBundlePeek: (id: string, path: string) => __TAURI_INVOKE<StudioBundlePeek>("studio_bundle_peek", { id, path }),
	studioBundleImport: (id: string, path: string, replace: boolean) => __TAURI_INVOKE<StudioBundleInfo>("studio_bundle_import", { id, path, replace }),
	studioBundlePeekUpload: (id: string, upload: string) => __TAURI_INVOKE<StudioBundlePeek>("studio_bundle_peek_upload", { id, upload }),
	studioBundleImportUpload: (id: string, upload: string, replace: boolean) => __TAURI_INVOKE<StudioBundleInfo>("studio_bundle_import_upload", { id, upload, replace }),
	studioAssetAddUpload: (id: string, folder: string, file: string, upload: string) => __TAURI_INVOKE<PackInfo>("studio_asset_add_upload", { id, folder, file, upload }),
	checkups: () => __TAURI_INVOKE<Checkups>("checkups"),
	checkupLanguage: (name: string) => __TAURI_INVOKE<void>("checkup_language", { name }),
	checkCrashNow: (id: string) => __TAURI_INVOKE<Checkup>("check_crash_now", { id }),
	forgetCheckup: (session: string) => __TAURI_INVOKE<void>("forget_checkup", { session }),
	cloudInfo: () => __TAURI_INVOKE<CloudInfo>("cloud_info"),
	driveInfo: () => __TAURI_INVOKE<DriveInfo>("drive_info"),
	driveSignIn: (kind: string) => __TAURI_INVOKE<DriveInfo>("drive_sign_in", { kind }),
	driveCancel: () => __TAURI_INVOKE<void>("drive_cancel"),
	driveSignOut: () => __TAURI_INVOKE<DriveInfo>("drive_sign_out"),
	driveKeep: (keep: number) => __TAURI_INVOKE<DriveInfo>("drive_keep", { keep }),
	setCloud: (info: CloudInfo, secret: string | null) => __TAURI_INVOKE<CloudInfo>("set_cloud", { info, secret }),
	testCloud: () => __TAURI_INVOKE<string>("test_cloud"),
	listAddonVersions: (id: string, projectId: string, projectType: string) => __TAURI_INVOKE<AddonVersion[]>("list_addon_versions", { id, projectId, projectType }),
	modrinthProjectDetail: (projectId: string) => __TAURI_INVOKE<ProjectDetail>("modrinth_project_detail", { projectId }),
	previewMrpack: (path: string) => __TAURI_INVOKE<MrpackFileEntry[]>("preview_mrpack", { path }),
	searchModpacks: (query: string, page: number | null) => __TAURI_INVOKE<CatalogPage>("search_modpacks", { query, page }),
	downloadModpack: (projectId: string) => __TAURI_INVOKE<string>("download_modpack", { projectId }),
	datapackFolder: (id: string) => __TAURI_INVOKE<string>("datapack_folder", { id }),
	searchDatapacks: (id: string, query: string, page: number | null) => __TAURI_INVOKE<CatalogPage>("search_datapacks", { id, query, page }),
	installDatapack: (id: string, projectId: string) => __TAURI_INVOKE<string>("install_datapack", { id, projectId }),
	previewCfpack: (path: string) => __TAURI_INVOKE<Pack>("preview_cfpack", { path }),
	importCfpack: (id: string, path: string) => __TAURI_INVOKE<CfImportResult>("import_cfpack", { id, path }),
	importMrpack: (input: MrpackImportInput) => __TAURI_INVOKE<number>("import_mrpack", { input }),
	scanAddons: (id: string) => __TAURI_INVOKE<AddonEntry[]>("scan_addons", { id }),
	toggleAddon: (id: string, fileName: string, kind: string) => __TAURI_INVOKE<string>("toggle_addon", { id, fileName, kind }),
	deleteAddon: (id: string, fileName: string, kind: string) => __TAURI_INVOKE<null>("delete_addon", { id, fileName, kind }),
	upgradeInstance: (input: UpgradeInput) => __TAURI_INVOKE<{
	serverId: string,
	fromVersion: string,
	toVersion: string,
	previousJar: string,
	createdAt: number,
	fromCore: string | null,
	toCore: string | null,
	fromBuild?: string,
} | null>("upgrade_instance", { input }),
	listUpgradeHistory: (id: string) => __TAURI_INVOKE<UpgradeHistoryEntry[]>("list_upgrade_history", { id }),
	rollbackLastUpgrade: (id: string) => __TAURI_INVOKE<{
	serverId: string,
	fromVersion: string,
	toVersion: string,
	previousJar: string,
	createdAt: number,
	fromCore: string | null,
	toCore: string | null,
	fromBuild?: string,
} | null>("rollback_last_upgrade", { id }),
	listAutomationHistory: (id: string) => __TAURI_INVOKE<AutomationHistoryEntry[]>("list_automation_history", { id }),
	getResourceHistory: (id: string) => __TAURI_INVOKE<ResourceSample[]>("get_resource_history", { id }),
	sendRconCommand: (id: string, command: string) => __TAURI_INVOKE<string>("send_rcon_command", { id, command }),
	readPlayerNbt: (id: string, uuid: string) => __TAURI_INVOKE<PlayerSnapshot>("read_player_nbt", { id, uuid }),
	editPlayerItem: (id: string, uuid: string, ender: boolean, slot: number, count: number) => __TAURI_INVOKE<null>("edit_player_item", { id, uuid, ender, slot, count }),
	listPlayerSpots: (id: string) => __TAURI_INVOKE<PlayerSpot[]>("list_player_spots", { id }),
	listDeaths: (id: string) => __TAURI_INVOKE<Death[]>("list_deaths", { id }),
	readWorldSettings: (id: string, world: string) => __TAURI_INVOKE<WorldSettings>("read_world_settings", { id, world }),
	saveWorldSettings: (input: WorldSettingsInput) => __TAURI_INVOKE<boolean>("save_world_settings", { input }),
	lookupMojangProfile: (name: string) => __TAURI_INVOKE<MojangProfile>("lookup_mojang_profile", { name }),
	getPlayerHeads: (uuids: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("get_player_heads", { uuids }),
	getHeadsByName: (names: string[]) => __TAURI_INVOKE<{ [key in string]: string }>("get_heads_by_name", { names }),
	listCrashReports: (id: string) => __TAURI_INVOKE<CrashReport[]>("list_crash_reports", { id }),
	searchAddonCatalog: (id: string, query: string, page: number | null, categories: string[] | null, environment: string | null, versions: string[] | null, loader: string | null, excluded: string[] | null) => __TAURI_INVOKE<CatalogPage>("search_addon_catalog", { id, query, page, categories, environment, versions, loader, excluded }),
	inspectAddons: (id: string) => __TAURI_INVOKE<AddonReport>("inspect_addons", { id }),
	checkAddonUpdates: (id: string) => __TAURI_INVOKE<AddonUpdate[]>("check_addon_updates", { id }),
	applyAddonUpdates: (id: string, fileNames: string[]) => __TAURI_INVOKE<AddonUpdateResult>("apply_addon_updates", { id, fileNames }),
	listPendingAddons: (id: string) => __TAURI_INVOKE<Waiting[]>("list_pending_addons", { id }),
	cancelPendingAddon: (id: string, entryId: string) => __TAURI_INVOKE<null>("cancel_pending_addon", { id, entryId }),
	listAddonRollbacks: (id: string) => __TAURI_INVOKE<AddonRollbackEntry[]>("list_addon_rollbacks", { id }),
	rollbackAddonUpdate: (id: string, storedName: string) => __TAURI_INVOKE<string>("rollback_addon_update", { id, storedName }),
	planAddonInstall: (id: string, projectId: string, installed: string[] | null) => __TAURI_INVOKE<InstallPlan>("plan_addon_install", { id, projectId, installed }),
	installAddonWithDependencies: (id: string, projectId: string, dependencies: string[], installed: string[] | null) => __TAURI_INVOKE<number>("install_addon_with_dependencies", { id, projectId, dependencies, installed }),
	listLogFiles: (id: string) => __TAURI_INVOKE<LogFile[]>("list_log_files", { id }),
	shareLog: (id: string, fileName: string, only: string[] | null) => __TAURI_INVOKE<string>("share_log", { id, fileName, only }),
	previewShareLog: (id: string, fileName: string, only: string[] | null) => __TAURI_INVOKE<SharePreview>("preview_share_log", { id, fileName, only }),
	readLogTimeline: (id: string, fileName: string, kind: string) => __TAURI_INVOKE<TimelineEvent[]>("read_log_timeline", { id, fileName, kind }),
	summarizeLogs: (id: string) => __TAURI_INVOKE<DailySummary[]>("summarize_logs", { id }),
	listBookmarks: (id: string) => __TAURI_INVOKE<Bookmark[]>("list_bookmarks", { id }),
	hiddenDeaths: (id: string) => __TAURI_INVOKE<string[]>("hidden_deaths", { id }),
	hideDeaths: (id: string, keys: string[]) => __TAURI_INVOKE<string[]>("hide_deaths", { id, keys }),
	saveBookmark: (input: BookmarkInput) => __TAURI_INVOKE<Bookmark>("save_bookmark", { input }),
	deleteBookmark: (id: string) => __TAURI_INVOKE<null>("delete_bookmark", { id }),
	exportMrpack: (id: string, target: string) => __TAURI_INVOKE<number>("export_mrpack", { id, target }),
	exportMrpackDownload: (id: string) => __TAURI_INVOKE<Handed>("export_mrpack_download", { id }),
	friendInvite: (id: string, address: string) => __TAURI_INVOKE<FriendInvite>("friend_invite", { id, address }),
	exportSettings: (target: string, display: string | null) => __TAURI_INVOKE<number>("export_settings", { target, display }),
	saveFilm: (target: string, film: string) => __TAURI_INVOKE<null>("save_film", { target, film }),
	saveMapPng: (target: string, png: string) => __TAURI_INVOKE<null>("save_map_png", { target, png }),
	importSettings: (source: string) => __TAURI_INVOKE<ImportSummary>("import_settings", { source }),
	listPanelHosts: () => __TAURI_INVOKE<PanelHostView[]>("list_panel_hosts"),
	savePanelHost: (host: PanelHost, key: string | null, appKey: string | null, detect: boolean) => __TAURI_INVOKE<null>("save_panel_host", { host, key, appKey, detect }),
	deletePanelHost: (id: string) => __TAURI_INVOKE<number>("delete_panel_host", { id }),
	testPanelHost: (url: string, key: string | null, appKey: string | null, role: PanelRole, hostId: string | null) => __TAURI_INVOKE<PanelProbe>("test_panel_host", { url, key, appKey, role, hostId }),
	panelCreateOptions: (hostId: string) => __TAURI_INVOKE<PanelCreateOptions>("panel_create_options", { hostId }),
	syncPanelServers: () => __TAURI_INVOKE<PanelSync>("sync_panel_servers"),
	panelUnhide: (hostId: string, identifier: string) => __TAURI_INVOKE<PanelSync>("panel_unhide", { hostId, identifier }),
	panelCall: (hostId: string, method: string, path: string, body: string | null) => __TAURI_INVOKE<string>("panel_call", { hostId, method, path, body }),
	sftpList: (side: Side, path: string) => __TAURI_INVOKE<Listing>("sftp_list", { side, path }),
	claudeInfo: (server: string) => __TAURI_INVOKE<ClaudeInfo>("claude_info", { server }),
	claudeVersion: () => __TAURI_INVOKE<string>("claude_version"),
	claudeUpdate: () => __TAURI_INVOKE<string>("claude_update"),
	claudeChatState: (server: string, engine: string, session: string) => __TAURI_INVOKE<ChatState>("claude_chat_state", { server, engine, session }),
	claudeChatOpen: (server: string, session: string, mode: string, model: string, effort: string, engine: string, codeMode: boolean, compact: number, boost: ChatBoost) => __TAURI_INVOKE<string>("claude_chat_open", { server, session, mode, model, effort, engine, codeMode, compact, boost }),
	claudeChatSend: (id: string, content: string) => __TAURI_INVOKE<null>("claude_chat_send", { id, content }),
	claudeChatAnswer: (id: string, requestId: string, allow: boolean, input: string | null, permissions: string | null, message: string | null) => __TAURI_INVOKE<null>("claude_chat_answer", { id, requestId, allow, input, permissions, message }),
	claudeChatInterrupt: (id: string) => __TAURI_INVOKE<null>("claude_chat_interrupt", { id }),
	claudeChatStopTask: (id: string, task: string) => __TAURI_INVOKE<null>("claude_chat_stop_task", { id, task }),
	claudeChatContext: (id: string) => __TAURI_INVOKE<null>("claude_chat_context", { id }),
	claudeChatMode: (id: string, mode: string) => __TAURI_INVOKE<null>("claude_chat_mode", { id, mode }),
	claudeChatModel: (id: string, model: string) => __TAURI_INVOKE<null>("claude_chat_model", { id, model }),
	claudeChatEffort: (id: string, effort: string) => __TAURI_INVOKE<null>("claude_chat_effort", { id, effort }),
	claudeChatHistory: (server: string, engine: string, session: string) => __TAURI_INVOKE<string[]>("claude_chat_history", { server, engine, session }),
	claudeChatSessions: (server: string) => __TAURI_INVOKE<ChatSession[]>("claude_chat_sessions", { server }),
	codexChatSessions: (server: string) => __TAURI_INVOKE<ChatSession[]>("codex_chat_sessions", { server }),
	codexChatEdit: (server: string, session: string, title: string | null) => __TAURI_INVOKE<null>("codex_chat_edit", { server, session, title }),
	codexAccounts: (server: string, action: string, id: string, name: string) => __TAURI_INVOKE<ClaudeAccounts>("codex_accounts", { server, action, id, name }),
	codexLimits: (server: string) => __TAURI_INVOKE<Limits>("codex_limits", { server }),
	agentSkills: (server: string) => __TAURI_INVOKE<AgentSkill[]>("agent_skills", { server }),
	saveAgentSkill: (server: string, old: string, name: string, description: string, body: string) => __TAURI_INVOKE<null>("save_agent_skill", { server, old, name, description, body }),
	setAgentSkillEnabled: (server: string, name: string, enabled: boolean) => __TAURI_INVOKE<null>("set_agent_skill_enabled", { server, name, enabled }),
	deleteAgentSkill: (server: string, name: string) => __TAURI_INVOKE<null>("delete_agent_skill", { server, name }),
	copyAgentSkill: (server: string, name: string, to: string) => __TAURI_INVOKE<null>("copy_agent_skill", { server, name, to }),
	claudeChatRename: (session: string, title: string) => __TAURI_INVOKE<null>("claude_chat_rename", { session, title }),
	claudeChatDelete: (server: string, session: string) => __TAURI_INVOKE<null>("claude_chat_delete", { server, session }),
	acpAgents: (refresh: boolean) => __TAURI_INVOKE<AcpAgent[]>("acp_agents", { refresh }),
	acpInstall: (agent: string) => __TAURI_INVOKE<null>("acp_install", { agent }),
	acpUninstall: (agent: string) => __TAURI_INVOKE<null>("acp_uninstall", { agent }),
	acpOpen: (server: string, agent: string, session: string) => __TAURI_INVOKE<AcpOpened>("acp_open", { server, agent, session }),
	acpAuthenticate: (id: string, method: string) => __TAURI_INVOKE<AcpOpened>("acp_authenticate", { id, method }),
	acpPrompt: (id: string, content: string) => __TAURI_INVOKE<null>("acp_prompt", { id, content }),
	acpCancel: (id: string) => __TAURI_INVOKE<null>("acp_cancel", { id }),
	acpAnswer: (id: string, requestId: string, option: string | null) => __TAURI_INVOKE<null>("acp_answer", { id, requestId, option }),
	acpSetMode: (id: string, mode: string) => __TAURI_INVOKE<null>("acp_set_mode", { id, mode }),
	acpSetConfig: (id: string, config: string, value: string) => __TAURI_INVOKE<string>("acp_set_config", { id, config, value }),
	acpClose: (id: string) => __TAURI_INVOKE<void>("acp_close", { id }),
	acpChats: (server: string) => __TAURI_INVOKE<AcpChatMeta[]>("acp_chats", { server }),
	acpChatRead: (server: string, id: string) => __TAURI_INVOKE<AcpChat>("acp_chat_read", { server, id }),
	acpChatSave: (server: string, chat: AcpChat) => __TAURI_INVOKE<null>("acp_chat_save", { server, chat }),
	acpChatDelete: (server: string, id: string) => __TAURI_INVOKE<null>("acp_chat_delete", { server, id }),
	studioOverview: (id: string) => __TAURI_INVOKE<StudioOverview>("studio_overview", { id }),
	studioRead: (id: string, kind: string, name: string) => __TAURI_INVOKE<StudioFile>("studio_read", { id, kind, name }),
	studioSave: (id: string, kind: string, name: string, text: string, hash: string) => __TAURI_INVOKE<StudioSaved>("studio_save", { id, kind, name, text, hash }),
	studioTemplate: (kind: string, name: string) => __TAURI_INVOKE<string>("studio_template", { kind, name }),
	studioHeldItem: (id: string, player: string) => __TAURI_INVOKE<string>("studio_held_item", { id, player }),
	studioSyncTargets: (id: string) => __TAURI_INVOKE<StudioSyncTarget[]>("studio_sync_targets", { id }),
	studioSync: (id: string, targets: string[], mirror: boolean) => __TAURI_INVOKE<string[]>("studio_sync", { id, targets, mirror }),
	studioStructureImport: (id: string, name: string, file: string, data: string) => __TAURI_INVOKE<StudioStructureInfo>("studio_structure_import", { id, name, file, data }),
	studioSetHeldItem: (id: string, player: string, item: string) => __TAURI_INVOKE<string>("studio_set_held_item", { id, player, item }),
	studioTestEvent: (id: string, event: string, rule: string, player: string, vars: { [key in string]: string }) => __TAURI_INVOKE<TestRun[]>("studio_test_event", { id, event, rule, player, vars }),
	studioWorldgenPreview: (generator: string, seed: string, world: string, x: number, z: number, size: number, step: number) => __TAURI_INVOKE<WorldgenPreview>("studio_worldgen_preview", { generator, seed, world, x, z, size, step }),
	studioWatch: (id: string) => __TAURI_INVOKE<boolean>("studio_watch", { id }),
	studioUnwatch: (id: string) => __TAURI_INVOKE<void>("studio_unwatch", { id }),
	msmpState: (id: string) => __TAURI_INVOKE<MsmpState>("msmp_state", { id }),
	msmpSetup: (id: string) => __TAURI_INVOKE<null>("msmp_setup", { id }),
	msmpSettings: (id: string) => __TAURI_INVOKE<MsmpSetting[]>("msmp_settings", { id }),
	msmpSetSetting: (id: string, key: string, value: string) => __TAURI_INVOKE<string>("msmp_set_setting", { id, key, value }),
	msmpRules: (id: string) => __TAURI_INVOKE<MsmpRule[]>("msmp_rules", { id }),
	msmpSetRule: (id: string, key: string, value: string) => __TAURI_INVOKE<null>("msmp_set_rule", { id, key, value }),
	claudeOpenFolder: (server: string) => __TAURI_INVOKE<null>("claude_open_folder", { server }),
	claudeWorkspaceList: (server: string, path: string) => __TAURI_INVOKE<BrowseEntry[]>("claude_workspace_list", { server, path }),
	claudeWorkspaceRead: (server: string, path: string) => __TAURI_INVOKE<string>("claude_workspace_read", { server, path }),
	claudeAccounts: (server: string) => __TAURI_INVOKE<ClaudeAccounts>("claude_accounts", { server }),
	claudeAttachPaths: (server: string, paths: string[]) => __TAURI_INVOKE<string[]>("claude_attach_paths", { server, paths }),
	claudeAttachBytes: (server: string, name: string, data: string) => __TAURI_INVOKE<string>("claude_attach_bytes", { server, name, data }),
	claudeAccountAdd: (name: string) => __TAURI_INVOKE<string>("claude_account_add", { name }),
	claudeAccountRename: (id: string, name: string) => __TAURI_INVOKE<null>("claude_account_rename", { id, name }),
	claudeAccountRemove: (id: string) => __TAURI_INVOKE<null>("claude_account_remove", { id }),
	claudeAccountLogout: (id: string) => __TAURI_INVOKE<null>("claude_account_logout", { id }),
	claudeAccountUse: (server: string, id: string) => __TAURI_INVOKE<null>("claude_account_use", { server, id }),
	claudeAccountLogin: (id: string) => __TAURI_INVOKE<null>("claude_account_login", { id }),
	codexLogin: (id: string) => __TAURI_INVOKE<null>("codex_login", { id }),
	codexModels: (server: string) => __TAURI_INVOKE<CodexModel[]>("codex_models", { server }),
	codexLiveModels: (server: string) => __TAURI_INVOKE<CodexModel[]>("codex_live_models", { server }),
	codexQueue: (id: string, key: string, body: string) => __TAURI_INVOKE<string>("codex_queue", { id, key, body }),
	codexRecover: (server: string) => __TAURI_INVOKE<string | null>("codex_recover", { server }),
	claudeAccountLoginCode: (code: string) => __TAURI_INVOKE<null>("claude_account_login_code", { code }),
	claudeAccountLoginCancel: () => __TAURI_INVOKE<void>("claude_account_login_cancel"),
	sftpMakeDir: (side: Side, dir: string, name: string) => __TAURI_INVOKE<null>("sftp_make_dir", { side, dir, name }),
	sftpRename: (side: Side, dir: string, from: string, to: string) => __TAURI_INVOKE<null>("sftp_rename", { side, dir, from, to }),
	sftpDelete: (side: Side, dir: string, names: string[]) => __TAURI_INVOKE<null>("sftp_delete", { side, dir, names }),
	sftpReadText: (side: Side, dir: string, name: string) => __TAURI_INVOKE<string>("sftp_read_text", { side, dir, name }),
	sftpWriteText: (side: Side, dir: string, name: string, text: string) => __TAURI_INVOKE<null>("sftp_write_text", { side, dir, name, text }),
	sftpTransfer: (job: string, from: Side, fromDir: string, names: string[], to: Side, toDir: string) => __TAURI_INVOKE<TransferResult>("sftp_transfer", { job, from, fromDir, names, to, toDir }),
	sftpCancel: (job: string) => __TAURI_INVOKE<void>("sftp_cancel", { job }),
	shellOpen: (id: string, cols: number, rows: number) => __TAURI_INVOKE<string>("shell_open", { id, cols, rows }),
	agentReadMemo: (id: string) => __TAURI_INVOKE<string>("agent_read_memo", { id }),
	proposalsList: (id: string) => __TAURI_INVOKE<Proposal[]>("proposals_list", { id }),
	proposalMerge: (id: string, proposal: string) => __TAURI_INVOKE<null>("proposal_merge", { id, proposal }),
	proposalReject: (id: string, proposal: string, reason: string) => __TAURI_INVOKE<null>("proposal_reject", { id, proposal, reason }),
	proposalTexts: (id: string, proposal: string) => __TAURI_INVOKE<ProposalTexts>("proposal_texts", { id, proposal }),
	monolinkTeamProposals: (team: string, instance: string, on: boolean) => __TAURI_INVOKE<TeamLink[]>("monolink_team_proposals", { team, instance, on }),
	storageView: (team: string) => __TAURI_INVOKE<StorageView>("storage_view", { team }),
	storagePutFile: (team: string, path: string, name: string, note: string, tags: string[]) => __TAURI_INVOKE<StorageItem>("storage_put_file", { team, path, name, note, tags }),
	storageTrash: (team: string, item: string, trashed: boolean) => __TAURI_INVOKE<null>("storage_trash", { team, item, trashed }),
	storageEmptyTrash: (team: string) => __TAURI_INVOKE<number>("storage_empty_trash", { team }),
	storageEdit: (team: string, item: string, name: string, note: string, tags: string[]) => __TAURI_INVOKE<StorageItem>("storage_edit", { team, item, name, note, tags }),
	storageDropVersion: (team: string, item: string, version: number) => __TAURI_INVOKE<null>("storage_drop_version", { team, item, version }),
	storageSetLimit: (team: string, gb: number) => __TAURI_INVOKE<null>("storage_set_limit", { team, gb }),
	storageToServer: (team: string, item: string, version: number, id: string, folder: string) => __TAURI_INVOKE<string>("storage_to_server", { team, item, version, id, folder }),
	storagePutFromServer: (team: string, id: string, path: string) => __TAURI_INVOKE<StorageItem>("storage_put_from_server", { team, id, path }),
	storageSaveCopy: (team: string, item: string, version: number, target: string) => __TAURI_INVOKE<null>("storage_save_copy", { team, item, version, target }),
	copyBetweenServers: (from: string, to: string, paths: string[]) => __TAURI_INVOKE<number>("copy_between_servers", { from, to, paths }),
	memoPeople: (id: string) => __TAURI_INVOKE<string[]>("memo_people", { id }),
	teamFaces: (id: string) => __TAURI_INVOKE<Face[]>("team_faces", { id }),
	agentUpdateTodo: (id: string, action: string, todo: string | null, text: string | null, status: string | null, assignee: string | null) => __TAURI_INVOKE<string>("agent_update_todo", { id, action, todo, text, status, assignee }),
	fileEditing: (id: string, path: string, closed: boolean) => __TAURI_INVOKE<OpenFile[]>("file_editing", { id, path, closed }),
	liveFile: (id: string, path: string, op: string, body: string) => __TAURI_INVOKE<string>("live_file", { id, path, op, body }),
	contentSyncLinks: (id: string) => __TAURI_INVOKE<SyncLink[]>("content_sync_links", { id }),
	contentSyncSave: (id: string, links: SyncLink[]) => __TAURI_INVOKE<SyncLink[]>("content_sync_save", { id, links }),
	contentSyncNow: (id: string, linkId: string) => __TAURI_INVOKE<string>("content_sync_now", { id, linkId }),
	shellInput: (session: string, data: string) => __TAURI_INVOKE<null>("shell_input", { session, data }),
	shellResize: (session: string, cols: number, rows: number) => __TAURI_INVOKE<null>("shell_resize", { session, cols, rows }),
	shellClose: (session: string) => __TAURI_INVOKE<void>("shell_close", { session }),
	panelStartup: (id: string) => __TAURI_INVOKE<PanelStartup>("panel_startup", { id }),
	setPanelVariable: (id: string, env: string, value: string) => __TAURI_INVOKE<null>("set_panel_variable", { id, env, value }),
	panelFreeAllocations: (hostId: string, node: number) => __TAURI_INVOKE<PanelAllocation[]>("panel_free_allocations", { hostId, node }),
	panelCreateServer: (hostId: string, server: PanelNewServer) => __TAURI_INVOKE<string>("panel_create_server", { hostId, server }),
	listSshHosts: () => __TAURI_INVOKE<SshHostView[]>("list_ssh_hosts"),
	browseRemoteDir: (hostId: string, path: string) => __TAURI_INVOKE<RemoteEntry[]>("browse_remote_dir", { hostId, path }),
	scanRemoteServers: (hostId: string) => __TAURI_INVOKE<FoundFolder[]>("scan_remote_servers", { hostId }),
	importRemoteInstance: (hostId: string, folder: string) => __TAURI_INVOKE<InstanceView>("import_remote_instance", { hostId, folder }),
	importRemoteArchive: (hostId: string, archivePath: string, name: string | null) => __TAURI_INVOKE<InstanceView>("import_remote_archive", { hostId, archivePath, name }),
	uploadInstanceToHost: (id: string, hostId: string) => __TAURI_INVOKE<InstanceView>("upload_instance_to_host", { id, hostId }),
	moveInstanceToHost: (id: string, hostId: string) => __TAURI_INVOKE<InstanceView>("move_instance_to_host", { id, hostId }),
	panelUsage: (id: string) => __TAURI_INVOKE<{
	state: string,
	cpu: number | null,
	memoryBytes: number | null,
	memoryLimitBytes: number | null,
	diskBytes: number | null,
	rxBytes: number | null,
	txBytes: number | null,
	uptimeMs: number | null,
} | null>("panel_usage", { id }),
	probeSshHost: (address: string, port: number) => __TAURI_INVOKE<HostKey>("probe_ssh_host", { address, port }),
	saveSshHost: (host: SshHost, secret: string | null) => __TAURI_INVOKE<null>("save_ssh_host", { host, secret }),
	ensureSshRoot: (hostId: string) => __TAURI_INVOKE<string>("ensure_ssh_root", { hostId }),
	deleteSshHost: (id: string) => __TAURI_INVOKE<number>("delete_ssh_host", { id }),
	testSshHost: (id: string) => __TAURI_INVOKE<BoxInfo>("test_ssh_host", { id }),
	retrySshHost: (id: string) => __TAURI_INVOKE<void>("retry_ssh_host", { id }),
	lanIp: () => __TAURI_INVOKE<string>("lan_ip"),
	vpsTunnelState: (id: string) => __TAURI_INVOKE<VpsTunnel>("vps_tunnel_state", { id }),
	relayState: () => __TAURI_INVOKE<RelayState>("relay_state"),
	sshPortOpen: (id: string) => __TAURI_INVOKE<boolean>("ssh_port_open", { id }),
	namesRefresh: () => __TAURI_INVOKE<void>("names_refresh"),
	vpsTunnelStart: (id: string, host: string, port: number) => __TAURI_INVOKE<VpsTunnel>("vps_tunnel_start", { id, host, port }),
	vpsTunnelStop: (id: string, forget: boolean) => __TAURI_INVOKE<VpsTunnel>("vps_tunnel_stop", { id, forget }),
	createFromModpack: (input: ModpackCreateInput) => __TAURI_INVOKE<InstanceView>("create_from_modpack", { input }),
	listLauncherInstances: () => __TAURI_INVOKE<LauncherInstance[]>("list_launcher_instances"),
	readLauncherInstance: (id: string) => __TAURI_INVOKE<LauncherContents>("read_launcher_instance", { id }),
	createFromLauncher: (input: LauncherCreateInput) => __TAURI_INVOKE<InstanceView>("create_from_launcher", { input }),
	compareWithLauncher: (id: string, instance: string) => __TAURI_INVOKE<MatchView>("compare_with_launcher", { id, instance }),
	matchWithLauncher: (input: MatchInput) => __TAURI_INVOKE<null>("match_with_launcher", { input }),
};

export type Account = {
	name: string,
	hash: string,
	role: string,
	servers?: string[],
};

export type AccountView = {
	status: string,
	user: string | null,
	server: string,
	live: string,
	error: string | null,
};

export type AcpAgent = {
	id: string,
	name: string,
	version: string,
	description: string,
	icon: string,
	repository: string,
	license: string,
	launch: string,
	ready: boolean,
	download: boolean,
};

export type AcpChat = {
	id: string,
	agent: string,
	title: string,
	updated: number | null,
	sessionId?: string,
	lines?: string,
};

export type AcpChatMeta = {
	id: string,
	agent: string,
	title: string,
	updated: number | null,
};

export type AcpOpened = {
	id: string,
	sessionId: string,
	agentInfo: string,
	modes: string,
	configOptions: string,
	authMethods: string,
	canLoad: boolean,
};

export type AddonAddResult = {
	added: string[],
	replaced: string[],
	queued: string[],
};

export type AddonCard = {
	fileName: string,
	projectId: string,
	title: string,
	summary: string,
	iconUrl: string | null,
	compatibility: string,
	warn: boolean,
	version: string,
};

export type AddonConflict = {
	kind: string,
	message: string,
	files: string[],
};

export type AddonEntry = {
	fileName: string,
	name: string,
	kind: string,
	enabled: boolean,
	metadata: string,
	compatibility: string,
	version: string,
	icon: string | null,
	ids: string[],
	needs: string[],
};

export type AddonReport = {
	addons: InstalledAddon[],
	conflicts: AddonConflict[],
	unknown: number,
	offline: boolean,
};

export type AddonRollbackEntry = {
	fileName: string,
	storedName: string,
	createdAt: number,
	version: string,
	replaces: string,
};

export type AddonStatus = {
	supported: boolean,
	reason: string,
	kind: string,
	installed: boolean,
	installedVersion: number | null,
	latestVersion: number,
	needsUpdate: boolean,
	running: boolean,
	folder: string,
};

export type AddonSwitch = {
	key: string,
	on: boolean,
	restart: boolean,
};

export type AddonUpdate = {
	fileName: string,
	displayName: string,
	currentVersion: string,
	newVersion: string,
	newFileName: string,
	downloadUrl: string,
	sha512: string,
	issues: UpdateIssue[],
};

export type AddonUpdateResult = {
	applied: number,
	queued: number,
};

export type AddonVersion = {
	id: string,
	name: string,
	channel: string,
	gameVersions: string[],
	loaders: string[],
	fits: boolean,
	changelog: string | null,
	changelogHtml: string | null,
	published: string,
	downloads: number,
};

export type AdvancementChange = {
	uuid: string,
	name: string,
	advancements: string[],
	grant: boolean,
	online: boolean,
};

export type AgentAsk = {
	id: string,
	who: string,
	role: string,
	team: string,
	server: string,
	serverName: string,
	command: string,
	path: string,
	text: string,
	detail: string,
	at: number | null,
	canChat: boolean,
};

export type AgentSkill = {
	name: string,
	description: string,
	body: string,
	enabled: boolean,
	updated: number | null,
};

export type Alert = {
	at: number,
	player: string,
	kind: string,
	count: number,
	total: number,
	other: string,
};

export type AppRelease = {
	version: string,
	published: string,
};

export type AppSettings = {
	autoBackupOnSave?: boolean,
	openConsoleOnStart?: boolean,
	defaultMemoryMib?: number,
	defaultJvmArgs?: string,
	keepBackupDays?: number,
	keepAutoBackups?: number,
	consoleLineLimit?: number,
	backupRoot?: string,
	backupWorldsOnly?: boolean,
	backupIncludeGit?: boolean,
	backupOnlyChanges?: boolean,
	webPanel?: boolean,
	webPanelPort?: number,
	webDirect?: boolean,
	webHttps?: boolean,
	webBind?: string,
	webAccounts?: Account[],
	webInvites?: Invite[],
	customRoles?: CustomRole[],
	relayName?: string,
	monolinkTeams?: TeamLink[],
	closeToTray?: boolean,
	trayHintShown?: boolean,
	discordPresence?: boolean,
	updateChannel?: string,
	anonymousStats?: boolean,
	keepAwake?: string,
	agentCrash?: boolean,
	agentMorning?: string,
	lagTps?: number,
	lagMinutes?: number,
	lagQuiet?: string[],
	trashDays?: number,
	mapStoreMib?: number,
};

export type ArchiveEntry = {
	path: string,
	size: number | null,
};

export type AuditEntry = {
	id: string,
	serverId: string,
	category: string,
	action: string,
	detail: string,
	createdAt: number,
};

export type AutomationHistoryEntry = {
	serverId: string,
	action: string,
	detail: string,
	createdAt: number,
};

export type BackupContents = {
	entries: BackupEntry[],
	exact: boolean,
};

export type BackupEntry = {
	path: string,
	sizeBytes: number,
	state: string,
};

export type BackupFile = {
	fileName: string,
	sizeMib: number | null,
	createdAt: number,
	note: string,
	worldsOnly: boolean,
	wholeMib?: number | null,
};

export type BindChoice = {
	address: string,
	label: string,
};

export type BlockArea = {
	world: string,
	x0: number,
	y0: number,
	z0: number,
	x1: number,
	y1: number,
	z1: number,
	deep?: boolean,
	packed?: boolean,
	past?: string,
};

export type BlockBox = {
	x: number,
	y: number,
	z: number,
	width: number,
	height: number,
	depth: number,
	names: string[],
	colors: number[],
	cells: string,
	light: string,
	missing: boolean,
	gaps: ([number, number, number])[],
	tints: number[],
	biomes: string,
	floor: number,
};

export type BlockChange = {
	at: number,
	player: string,
	uuid: string,
	world: string,
	x: number,
	y: number,
	z: number,
	action: string,
	from: string,
	to: string,
};

export type BlockEdit = {
	area: [number, number, number, number, number, number],
	block: string,
	only: string,
};

export type BlockEditAsk = {
	world: string,
	edits: BlockEdit[],
};

export type BlockLogPage = {
	days: string[],
	day: string,
	players: string[],
	changes: BlockChange[],
	more: boolean,
};

export type BlockLook = {
	boxes: LookBox[],
	quads: LookQuad[],
	clear: number,
	cross: string,
	crossTint: number,
	crossBiome: number,
	full: boolean,
	hidden: boolean,
};

export type BlockProp = {
	name: string,
	values: string[],
};

export type BlockProposal = {
	id: string,
	server: string,
	serverName: string,
	world: string,
	note: string,
	step: string,
	edits: BlockEdit[],
	blocks: number,
	unloaded: number,
};

export type BlockSkins = {
	version: string,
	waiting: boolean,
	looks: { [key in string]: BlockLook },
	files: { [key in string]: string },
};

export type Bookmark = {
	id: string,
	serverId: string,
	name: string,
	dimension: string,
	x: number,
	y: number,
	z: number,
	note?: string,
	createdAt: number,
};

export type BookmarkInput = {
	id: string | null,
	serverId: string,
	name: string,
	dimension: string,
	x: number,
	y: number,
	z: number,
	note?: string,
};

export type BoxInfo = {
	os: string,
	java: string,
	screen: boolean,
	tmux: boolean,
	servers: FoundServer[],
};

export type BrowseEntry = {
	name: string,
	path: string,
	isDir: boolean,
	sizeBytes: number,
	editable: boolean,
	modifiedAt: number,
	itemCount: number,
};

export type BrowsePage = {
	entries: BrowseEntry[],
	total: number,
	offset: number,
};

export type BuildResult = {
	ok: boolean,
	jar: string,
	log: string,
};

export type CatalogHit = {
	source: string,
	projectId: string,
	title: string,
	description: string,
	projectType: string,
	installable: boolean,
	pageUrl: string,
	iconUrl: string | null,
	author: string | null,
	downloads: number | null,
	follows: number | null,
	updatedAt: number | null,
	loaders: string[],
	versions: string[],
};

export type CatalogPage = {
	hits: CatalogHit[],
	hasMore: boolean,
	page: number,
};

export type CfImportResult = {
	overrides: number,
	left: number,
	listPath: string,
};

export type ChatBoost = {
	fast: boolean,
	ultra: boolean,
	skills: boolean,
};

export type ChatSession = {
	id: string,
	title: string,
	updated: number | null,
	created: number | null,
	chat: string,
	busy: boolean,
};

export type ChatState = {
	id: string,
	pending: string[],
	session: string,
	fast: boolean,
	ultra: boolean,
};

export type Checkup = {
	server?: string,
	kind?: string,
	at?: number,
	session?: string,
	text?: string,
	ok?: boolean,
	asked?: boolean,
};

export type Checkups = {
	checks: Checkup[],
	running: string[],
};

export type ClaudeAccount = {
	id: string,
	name: string,
	loggedIn: boolean,
	email: string,
	displayName: string,
	plan: string,
};

export type ClaudeAccounts = {
	accounts: ClaudeAccount[],
	current: string,
};

export type ClaudeInfo = {
	path: string,
	workspace: string,
	history: boolean,
	codex: string,
	codexLoggedIn: boolean,
	codexEmail: string,
	codexPlan: string,
	codexHistory: boolean,
};

export type Cleanable = {
	kind: string,
	files: number,
	bytes: number,
};

export type ClientAccount = {
	offlineName?: string,
};

export type ClientContent = {
	kind: string,
	fileName: string,
	name: string,
	version: string,
	enabled: boolean,
	folder: boolean,
	size: number | null,
	icon: string | null,
};

export type ClientContentCard = {
	kind: string,
	fileName: string,
	projectId: string,
	title: string,
	iconUrl: string | null,
	newVersion: string,
};

export type ClientInstance = {
	id: string,
	name: string,
	version: string,
	loader: string,
	group?: string,
	createdAt: number,
	lastPlayed?: number,
};

export type ClientRun = {
	id: string,
	stage: string,
	done: number,
	total: number,
	error: string,
};

export type Clip = {
	from: number,
	to: number,
	area: BlockArea,
	terrain: BlockBox,
	changes: BlockChange[],
	moves: PlayerMove[],
	mobs?: ClipMob[],
	health?: ClipHealth[],
	chats?: ClipChat[],
};

export type ClipChat = {
	at: number,
	player: string,
	text: string,
};

export type ClipHealth = {
	at: number,
	player: string,
	health: number | null,
	most: number | null,
	food: number,
};

export type ClipList = ClipList_Serialize | ClipList_Deserialize;

export type ClipList_Deserialize = {
	on?: boolean,
	clips?: Incident[],
	removed?: string[],
};

export type ClipList_Serialize = {
	on: boolean,
	clips: Incident[],
	removed?: string[],
};

export type ClipMob = {
	at: number,
	id: number,
	kind: string,
	name: string,
	x: number | null,
	y: number | null,
	z: number | null,
	yaw: number | null,
	height: number | null,
	gone: boolean,
};

export type CloudInfo = {
	endpoint: string,
	region: string,
	bucket: string,
	prefix: string,
	keyId: string,
	hasSecret: boolean,
	on: boolean,
	last: string,
};

export type CodeNeeds = {
	print: string,
	permissions: string[],
	granted: string[] | null,
};

export type CodexModel = {
	slug: string,
	name: string,
	description: string,
	efforts: string[],
};

export type CommandBook = {
	nodes: CommandNode[],
	flat: ServerCommand[],
};

export type CommandNode = {
	kind: string,
	name: string | null,
	children: number[],
	redirect: number | null,
	run: boolean,
	from: string | null,
};

export type Conduct = {
	marks: Mark[],
	alerts: Alert[],
	reports: Report[],
	watch: boolean,
	canReport: boolean,
};

export type CoreBuild = {
	id: string,
	label: string,
	channel: string,
	stable: boolean,
	when: string,
};

export type CoreBuildNews = {
	current: string,
	newest: string,
	channel: string,
	behind: boolean,
	unknown: boolean,
};

export type CrashReport = {
	fileName: string,
	createdAt: number,
	description: string,
	exception: string,
	suspects: string[],
	excerpt: string,
};

export type CreateInstanceInput = {
	name: string,
	core: string,
	version: string,
	coreBuild?: string,
	maxMemoryMib?: number,
	minMemoryMib?: number,
	eulaAccepted: boolean,
	operationId?: string,
};

export type CulpritState = {
	phase: string,
	runs: number,
	left: number,
	total: number,
	culprits: string[],
	note: string,
};

export type CustomRole = {
	id: string,
	name: string,
	perms?: string[],
};

export type DailySummary = {
	date: string,
	fileName: string,
	joins: number,
	chats: number,
	deaths: number,
	errors: number,
	uniquePlayers: number,
	busiestPlayer: string,
};

export type DbHostInput = {
	id: string | null,
	name: string,
	address: string,
	port: number,
	username: string,
	password: string | null,
	sshHost: string,
};

export type DbHostView = {
	id: string,
	name: string,
	address: string,
	port: number,
	username: string,
	sshHost: string,
	hasPassword: boolean,
	databases: number,
	plain: boolean,
};

export type DbLinkInput = {
	address: string,
	port: number,
	database: string,
	username: string,
	password: string,
	sshHost: string,
};

export type Death = {
	player: string,
	uuid: string,
	dimension: string,
	x: number | null,
	y: number | null,
	z: number | null,
	at: number,
	text: string,
};

export type DependencyInfo = {
	projectId: string,
	title: string,
	iconUrl: string | null,
	versionName: string,
	required: boolean,
	alreadyInstalled: boolean,
	fileName: string,
	downloadUrl: string,
	sha512: string,
};

export type Detected = {
	core: string,
	version: string,
	port: number,
	jar: string,
};

export type DevRepo = {
	id: string,
	serverId: string,
	url: string,
	dir: string,
	build: string,
	command?: string,
	output?: string,
	lastBuild?: number,
	lastJar?: string,
};

export type DiscordPresence = {
	details: string,
	state: string,
	startedAt: number | null,
};

export type DiskEntry = {
	path: string,
	bytes: number,
	directory: boolean,
};

export type DiskReport = {
	entries: DiskEntry[],
	totalBytes: number,
	freeBytes: number,
	backupsBytes: number,
	trashBytes: number,
	cleanable: Cleanable[],
};

export type DriveDeed = { kind: "slot"; at: number } | { kind: "drop"; all: boolean } | { kind: "swap" } | { kind: "fly" } | { kind: "pack"; on: boolean } | { kind: "click"; own: boolean; at: number; right: boolean; shift: boolean };

export type DriveHands = {
	left: boolean,
	right: boolean,
	sneak: boolean,
	sprint: boolean,
};

export type DriveInfo = {
	google: boolean,
	microsoft: boolean,
	kind: string,
	keep: number,
	last: string,
};

export type DriveInput = {
	forward: number | null,
	left: number | null,
	jump: boolean,
	yaw: number | null,
	pitch: number | null,
	hit: boolean,
	useBlock: boolean,
	close?: boolean,
	hands?: DriveHands | null,
	deeds?: DriveDeed[],
};

export type DriveServer = {
	id: string,
	on: boolean,
	needs: string,
};

export type Enchantment = {
	id: string,
	level: number,
};

export type EntityKind = {
	type: string,
	count: number,
};

export type ExtDrawing = {
	layers: ExtLayer[],
	again: number,
};

export type ExtKind = "point" | "line" | "area" | "chunks";

export type ExtLayer = {
	id: string,
	name: string,
	note: string,
	shapes: ExtShape[],
};

export type ExtPlayer = {
	name: string,
	world: string,
	x: number | null,
	y: number | null,
	z: number | null,
};

export type ExtShape = {
	kind: ExtKind,
	world: string,
	at: (number | null)[],
	high: (number | null)[],
	color: string,
	width: number,
	label: string,
	info: ([string, string])[],
};

export type Face = {
	who: string,
	handle: string,
	avatar: string | null,
};

export type FetchedMods = {
	fetched: number,
	left: number,
	clientOnly: number,
};

export type FileBefore = {
	path: string,
	hash: string | null,
};

export type FileRow = {
	name: string,
	directory: boolean,
	sizeBytes: number,
	modifiedAt: number,
};

export type FileView = {
	kind: string,
	text: string,
	entries: ArchiveEntry[],
	note: string,
};

export type Forks = {
	pumpkin: boolean,
	nova: boolean,
};

export type FoundBlocks = {
	spots: ([number, number, number, number])[],
	more: boolean,
};

export type FoundFolder = {
	name: string,
	path: string,
} & Detected;

export type FoundServer = {
	pid: number,
	user: string,
	folder: string,
	command: string,
};

export type FriendInvite = {
	link: string,
	mods: number,
	byHand: string[],
	digest: string,
};

export type GalleryItem = {
	url: string,
	title: string | null,
	description: string | null,
	featured: boolean,
};

export type GameAdvancement = {
	id: string,
	parent: string,
	title: string,
	description: string,
	icon: string,
	frame: string,
	needs: string[][],
};

export type GameEvent = GameEvent_Serialize | GameEvent_Deserialize;

export type GameEvent_Deserialize = {
	at: number,
	kind: string,
	player: string | null,
	world: string | null,
	x: number | null,
	y: number | null,
	z: number | null,
	tps: number | null,
	mspt: number | null,
	memoryMib: number | null,
	players: number | null,
	chunks: number | null,
	entities: number | null,
	from: number | null,
	placed: { [key in string]: number } | null,
	broken: { [key in string]: number } | null,
};

export type GameEvent_Serialize = {
	at: number,
	kind: string,
	player?: string | null,
	world?: string | null,
	x?: number | null,
	y?: number | null,
	z?: number | null,
	tps?: number | null,
	mspt?: number | null,
	memoryMib?: number | null,
	players?: number | null,
	chunks?: number | null,
	entities?: number | null,
	from?: number | null,
	placed?: { [key in string]: number } | null,
	broken?: { [key in string]: number } | null,
};

export type GameFiles = {
	version: string,
	files: { [key in string]: string },
};

export type GameRule = {
	name: string,
	value: string,
};

export type GameSound = {
	data: string,
	volume: number | null,
	pitch: number | null,
};

export type GitChange = {
	path: string,
	state: string,
};

export type GitCommit = {
	hash: string,
	short: string,
	author: string,
	at: number,
	message: string,
	files: number,
};

export type GitState = {
	installed: boolean,
	repo: boolean,
	branch: string,
	remote: string,
	changes: GitChange[],
	ahead: number,
	behind: number,
};

export type Handed = {
	name: string,
	data: string,
};

export type HandleCheck = {
	ok: boolean,
	handle: string | null,
	reason: string | null,
};

export type HistoryEvent = {
	at: number,
	kind: string,
	text: string,
};

export type HistorySession = {
	start: number,
	end: number,
	world: string,
};

export type HostKey = {
	algorithm: string,
	fingerprint: string,
	changed: boolean,
};

export type Hotspot = Hotspot_Serialize | Hotspot_Deserialize;

export type Hotspot_Deserialize = {
	world: string | null,
	x: number,
	z: number,
	count: number,
	top: string | null,
};

export type Hotspot_Serialize = {
	world?: string | null,
	x: number,
	z: number,
	count: number,
	top?: string | null,
};

export type ImportSummary = {
	instances: number,
	bookmarks: number,
	skipped: number,
};

export type Incident = {
	id: string,
	kind: string,
	at: number,
	until: number,
	player: string,
	uuid: string,
	world: string,
	x: number,
	y: number,
	z: number,
	text: string,
};

export type InstallPlan = {
	title: string,
	fileName: string,
	downloadUrl: string,
	sha512: string,
	dependencies: DependencyInfo[],
};

export type InstalledAddon = {
	fileName: string,
	modId: string,
	displayName: string,
	version: string,
	enabled: boolean,
	sha512: string,
	projectId: string | null,
	projectTitle: string | null,
	loaders: string[],
	gameVersions: string[],
};

export type InstanceView = {
	status: string,
	uptimeSeconds: number | null,
	crashReason: string | null,
	ready: boolean,
	checking?: boolean,
	unreachable?: boolean,
	missing?: boolean,
	applying?: boolean,
} & ServerInstance;

export type Integrations = {
	essentials: boolean,
	luckperms: string,
	extensions: string[],
};

export type InventoryItem = {
	id: string,
	count: number,
	slot: number,
	name: string,
	damage: number,
	maxDamage: number,
	enchantments: Enchantment[],
};

export type Invite = {
	id: string,
	digest?: string,
	server: string,
	role: string,
	expires: number,
};

export type InviteLink = {
	id: string,
	link: string,
	role: string,
	expires: number,
};

export type ItemLogPage = {
	days: string[],
	day: string,
	players: string[],
	moves: ItemMove[],
};

export type ItemMove = {
	at: number,
	player: string,
	world: string,
	x: number,
	y: number,
	z: number,
	taken: boolean,
	item: string,
	count: number,
	container: string,
};

export type ItemPictures = {
	icons: { [key in string]: string },
	waiting: boolean,
};

export type JavaProcess = {
	pid: number,
	label: string,
	detail: string | null,
	serverId: string | null,
	orphan: boolean,
	memoryMib: number,
};

export type JavaRuntime = {
	path: string,
	major: number,
	source: string,
	managed: boolean,
};

export type JvmCollector = {
	name: string,
	count: number,
	ms: number,
};

export type JvmLive = {
	uptimeMs: number,
	vm: string,
	gc: JvmCollector[],
	pools: JvmPool[],
	threads: number,
	daemonThreads: number,
	peakThreads: number,
	classes: number,
	processCpu: number | null,
	ticks: TickSpread | null,
};

export type JvmPool = {
	name: string,
	heap: boolean,
	usedMib: number,
	maxMib: number,
};

export type LagDiagnosis = {
	hasLive: boolean,
	lagging: boolean,
	tps: number | null,
	mspt: number | null,
	findings: LagFinding[],
	spark: SparkInfo | null,
};

export type LagFinding = {
	kind: string,
	level: string,
	value: number | null,
	limit: number | null,
	world: string | null,
	x: number | null,
	z: number | null,
	subject: string | null,
};

export type LastDeath = {
	dimension: string,
	x: number,
	y: number,
	z: number,
};

export type LaunchSettingsInput = {
	id: string,
	maxMemoryMib: number,
	minMemoryMib?: number,
	jvmArgs: string,
	javaPath?: string,
	memoryDefault?: boolean,
	jvmDefault?: boolean,
};

export type LauncherContents = {
	mods: LauncherMod[],
	worlds: string[],
	guessed: boolean,
};

export type LauncherCreateInput = {
	id: string,
	mods: string[],
	world?: string,
	operationId?: string,
	maxMemoryMib?: number,
};

export type LauncherInstance = {
	id: string,
	name: string,
	version: string,
	core: string,
	icon: string | null,
};

export type LauncherMod = {
	file: string,
	name: string,
	version: string,
	icon: string | null,
	server: boolean,
};

export type Limits = {
	primary: Window | null,
	secondary: Window | null,
};

export type Listing = {
	path: string,
	parent: string | null,
	entries: FileRow[],
};

export type LivePlayer = LivePlayer_Serialize | LivePlayer_Deserialize;

export type LivePlayer_Deserialize = {
	name: string,
	world: string | null,
	x: number | null,
	y: number | null,
	z: number | null,
	health: number,
	food: number,
	ping: number,
};

export type LivePlayer_Serialize = {
	name: string,
	world?: string | null,
	x: number | null,
	y: number | null,
	z: number | null,
	health: number,
	food: number,
	ping: number,
};

export type LiveState = LiveState_Serialize | LiveState_Deserialize;

export type LiveState_Deserialize = {
	at: number,
	tps: number | null,
	mspt: number | null,
	memoryMib: number | null,
	maxMemoryMib: number | null,
	chunks: number | null,
	entities: number | null,
	entityKinds: EntityKind[],
	hotspots: Hotspot_Deserialize[],
	worlds: LiveWorld[],
	players: LivePlayer_Deserialize[],
	jvm: JvmLive | null,
};

export type LiveState_Serialize = {
	at: number,
	tps?: number | null,
	mspt?: number | null,
	memoryMib?: number | null,
	maxMemoryMib?: number | null,
	chunks?: number | null,
	entities?: number | null,
	entityKinds: EntityKind[],
	hotspots: Hotspot_Serialize[],
	worlds: LiveWorld[],
	players: LivePlayer_Serialize[],
	jvm?: JvmLive | null,
};

export type LiveWorld = {
	name: string,
	chunks: number,
	entities: number,
};

export type LoadedChunks = {
	at: number | null,
	worlds: LoadedWorld[],
};

export type LoadedWorld = {
	world: string,
	chunks: number[],
	forced: number[],
};

export type LogFile = {
	fileName: string,
	sizeBytes: number,
	modifiedAt: number,
	compressed: boolean,
};

export type LookBox = {
	from: (number | null)[],
	to: (number | null)[],
	faces: LookFace[],
	spin: LookSpin | null,
};

export type LookFace = {
	join: LookJoin | null,
	dir: number,
	texture: string,
	tint: number,
	uv: (number | null)[],
	turn: number,
	biome: number,
};

export type LookJoin = {
	up: number,
	right: number,
	open: boolean,
	sheets: string[],
};

export type LookQuad = {
	texture: string,
	tint: number,
	biome: number,
	points: (number | null)[],
	uvs: (number | null)[],
};

export type LookSpin = {
	axis: number,
	angle: number | null,
	origin: (number | null)[],
};

export type LpGroup = {
	name: string,
	weight: number | null,
	prefix: string,
	parents: string[],
	permissions: LpPermission[],
};

export type LpPermission = {
	node: string,
	value: boolean,
	context: string,
	temporary: boolean,
};

export type LpTrack = {
	name: string,
	groups: string[],
};

export type LpUser = {
	uuid: string,
	name: string,
	primary: string,
	groups: string[],
	permissions: number,
	own: LpPermission[],
};

export type LuckPermsData = {
	command: string,
	groups: LpGroup[],
	users: LpUser[],
	tracks: LpTrack[],
};

export type MapPack = {
	id: string,
	name: string,
	about: string,
	icon: string | null,
	on: boolean,
	ofServer: boolean,
	author: string,
	extension: boolean,
	builtIn: boolean,
	code: CodeNeeds | null,
};

export type MapWebView = {
	supported: boolean,
	reason: string,
	addonReady: boolean,
	enabled: boolean,
	port: number,
	private: boolean,
	players: boolean,
	running: boolean,
	error: string,
	path: string,
	lanUrl: string,
};

export type Mark = {
	id: string,
	at: number,
	name: string,
	uuid: string,
	kind: string,
	reason: string,
	until: number,
	liftedAt: number,
};

export type MarketInstall = {
	fileName: string,
	projectId: string,
	version: string,
};

export type MarketUpdate = {
	fileName: string,
	projectId: string,
	title: string,
	version: string,
	latest: string,
};

export type Masked = {
	ips: number,
	paths: number,
	secrets: number,
};

export type MatchFile = {
	file: string,
	version: string,
};

export type MatchInput = {
	id: string,
	instance: string,
	toServer: boolean,
	take: string[],
	remove: string[],
};

export type MatchRow = {
	id: string,
	name: string,
	server: MatchFile | null,
	instance: MatchFile | null,
};

export type MatchView = {
	rows: MatchRow[],
	guessed: boolean,
};

export type Miner = {
	player: string,
	uuid: string,
	stone: number,
	veins: number,
	typical: number | null,
	level: MiningLevel,
	finds: OreFind[],
};

export type MiningLevel = "high" | "watch" | "usual";

export type MiningReport = {
	days: string[],
	miners: Miner[],
	more: boolean,
};

export type ModMob = {
	shape: string,
	like: string,
	skin: string,
};

export type ModRef = {
	project: number,
	file: number,
	required: boolean,
	url: string,
};

export type ModpackCreateInput = {
	projectId: string,
	path?: string | null,
	operationId?: string,
	maxMemoryMib?: number,
};

export type MojangProfile = {
	uuid: string,
	name: string,
	head?: string,
	fetchedAt?: number,
};

export type MoveWindow = {
	x0: number,
	z0: number,
	x1: number,
	z1: number,
	from: number | null,
	to: number | null,
};

export type MrpackFileEntry = {
	path: string,
	compatibility: string,
	downloadCount: number,
};

export type MrpackImportInput = {
	id: string,
	path: string,
	includeClientOnly: boolean,
};

export type MsmpRule = {
	key: string,
	kind: string,
	value: string,
};

export type MsmpSetting = {
	key: string,
	kind: string,
	value: string,
};

export type MsmpState = {
	supported: boolean,
	reason: string,
	ready: boolean,
	running: boolean,
	connected: boolean,
	apiVersion: string,
	error: string,
};

export type NbtAction = { type: "refresh" } | { type: "toggle"; path: NbtStep[] } | { type: "expandAll"; path: NbtStep[] } | { type: "collapseAll" } | { type: "set"; path: NbtStep[]; text: string } | { type: "setSnbt"; path: NbtStep[]; snbt: string } | { type: "rename"; path: NbtStep[]; name: string } | { type: "remove"; path: NbtStep[] } | { type: "add"; path: NbtStep[]; kind: number; name: string } | { type: "paste"; path: NbtStep[]; snbt: string; name: string } | { type: "undo" } | { type: "redo" };

export type NbtChunk = {
	index: number,
	x: number,
	z: number,
	timestamp: number,
	bytes: number,
	external: boolean,
};

export type NbtRow = {
	path: NbtStep[],
	depth: number,
	label: string,
	kind: number,
	preview: string,
	children: number,
	open: boolean,
	hit: boolean,
	text: string | null,
};

export type NbtStep = number | string;

export type NbtView = {
	session: string,
	rows: NbtRow[],
	dirty: boolean,
	canUndo: boolean,
	canRedo: boolean,
	compression: string,
	isRegion: boolean,
	regionAt: [number, number] | null,
	chunk: number | null,
	chunks: NbtChunk[] | null,
	focus: NbtStep[] | null,
};

export type NetJoin = {
	name?: string,
	ip?: string,
	fresh?: boolean,
	ago?: number,
};

export type NetPlayer = {
	name?: string,
	ip?: string,
	ping?: number,
	in?: number,
	out?: number,
};

export type NetSpeed = {
	in: number,
	out: number,
};

export type NetState = {
	at?: number,
	in?: number,
	out?: number,
	opened?: number,
	players?: NetPlayer[],
	joins?: NetJoin[],
	visits?: NetVisits,
	banned?: string[],
	history?: ([number, number])[],
};

export type NetTrouble = {
	kind: string,
	ip: string,
	count: number,
	sources: number,
};

export type NetView = {
	state: NetState,
	troubles: NetTrouble[],
	computer: NetSpeed | null,
};

export type NetVisit = {
	ip?: string,
	opened?: number,
	blocked?: boolean,
};

export type NetVisits = {
	sources?: number,
	top?: NetVisit[],
};

export type OpenFile = {
	path: string,
	people: string[],
};

export type OreFind = {
	at: number,
	world: string,
	x: number,
	y: number,
	z: number,
	ore: string,
	blocks: number,
	dug: number,
};

export type Pack = {
	name: string,
	version: string,
	author: string,
	gameVersion: string,
	loader: string,
	loaderVersion: string,
	mods: ModRef[],
	overrideCount: number,
	bundledMods: number,
};

export type PackInfo = {
	schema: number,
	sha1: string,
	bytes: number,
	built: number,
	format: number,
	counts: { [key in string]: number },
	sending?: Sending,
};

export type PanelAllocation = {
	id: number,
	ip: string,
	alias: string,
	port: number,
};

export type PanelCreateOptions = {
	me: number,
	users: PanelUser[],
	nodes: PanelNode[],
	eggs: PanelEgg[],
};

export type PanelEgg = {
	id: number,
	nest: string,
	name: string,
	images: PanelImage[],
	startup: string,
	variables: PanelEggVariable[],
};

export type PanelEggVariable = {
	name: string,
	env: string,
	defaultValue: string,
	description: string,
};

export type PanelHost = {
	id: string,
	name: string,
	url: string,
	role?: PanelRole,
	hidden?: string[],
	kind?: PanelKind,
};

export type PanelHostView = {
	hasKey: boolean,
	hasAppKey: boolean,
} & PanelHost;

export type PanelImage = {
	label: string,
	image: string,
};

export type PanelKind = "hydrodactyl" | "pterodactyl" | "pelican";

export type PanelNewServer = {
	name: string,
	owner: number,
	egg: number,
	dockerImage: string,
	startup: string,
	environment: { [key in string]: string },
	memoryMib: number,
	diskMib: number,
	cpu: number,
	allocation: number,
};

export type PanelNode = {
	id: number,
	name: string,
};

export type PanelProbe = {
	servers: PanelServer[],
	kind: PanelKind,
	daemon: string,
	permissions: string[],
	username: string,
	admin: boolean,
	accountKey: boolean,
};

export type PanelRole = "user" | "admin";

export type PanelServer = {
	identifier: string,
	name: string,
	node: string,
	daemon: string,
	memoryLimitMib: number,
	port: number,
	suspended: boolean,
	owner?: boolean,
};

export type PanelStartup = {
	command: string,
	dockerImage: string,
	variables: PanelVariable[],
};

export type PanelStats = {
	state: string,
	cpu: number | null,
	memoryBytes: number | null,
	memoryLimitBytes: number | null,
	diskBytes: number | null,
	rxBytes: number | null,
	txBytes: number | null,
	uptimeMs: number | null,
};

export type PanelSync = {
	added: number,
	removed: number,
	failed: string[],
};

export type PanelUser = {
	id: number,
	username: string,
	email: string,
};

export type PanelVariable = {
	name: string,
	description: string,
	env: string,
	value: string,
	defaultValue: string,
	editable: boolean,
	rules: string,
};

export type ParsedLogEntry = {
	line: string,
	level: string,
	event: string,
	source: string,
};

export type PastPoint = {
	file: string,
	at: number,
	note: string,
	recorded: boolean,
};

export type Paused = {
	file: string,
	reason: string,
};

export type PendingCrash = {
	kind: string,
	message: string,
	detail: string,
	version: string,
	os: string,
	at: number,
};

export type PingSnapshot = {
	online: number,
	max: number,
	names: string[],
};

export type PlayerAccessInput = {
	id: string,
	name: string,
	uuid: string,
	action: string,
	reason?: string,
	minutes?: number,
	want?: boolean | null,
};

export type PlayerAccessResult = {
	viaConsole: boolean,
	added: boolean,
	failed: string[],
};

export type PlayerActivityEntry = {
	name: string,
	sessions: number,
	lastSeenAt: number,
};

export type PlayerAdvancement = {
	id: string,
	done: boolean,
	at: string,
	got: string[],
};

export type PlayerDataFile = {
	path: string,
	kind: string,
	size: number,
	modifiedAt: number,
};

export type PlayerEntry = {
	name: string,
	uuid: string,
	whitelisted: boolean,
	operator: boolean,
	banned: boolean,
	source: string,
};

export type PlayerHistory = {
	firstSeen: number,
	lastSeen: number,
	playSeconds: number,
	sessions: HistorySession[],
	events: HistoryEvent[],
};

export type PlayerInfo = {
	uuid: string,
	playSeconds: number | null,
	stats: PlayerStatGroup[],
	advancements: PlayerAdvancement[] | null,
	sessions: PlayerSession[],
	chats: number,
	commands: number,
	files: PlayerDataFile[],
	lastSavedAt: number,
	history: PlayerHistory | null,
};

export type PlayerMove = {
	at: number,
	player: string,
	x: number | null,
	y: number | null,
	z: number | null,
	yaw: number | null,
};

export type PlayerParts = {
	inventory: boolean,
	ender: boolean,
	experience: boolean,
};

export type PlayerRank = {
	uuid: string,
	playSeconds: number | null,
	deaths: number | null,
	mobKills: number | null,
	playerKills: number | null,
	mined: number | null,
	distance: number | null,
};

export type PlayerSave = {
	source: string,
	fileName: string,
	at: number,
	note: string,
	empty: boolean,
};

export type PlayerSession = {
	joined: string,
	left: string,
};

export type PlayerSkin = {
	name: string,
	skin: string,
	slim: boolean,
	real: boolean,
};

export type PlayerSnapshot = {
	uuid: string,
	dimension: string,
	position: [(number | null), (number | null), (number | null)],
	health: number | null,
	food: number,
	experienceLevel: number,
	experienceProgress: number | null,
	gameMode: string,
	inventory: InventoryItem[],
	enderItems: InventoryItem[],
	modifiedAt: number,
	live: boolean,
	lastDeath: LastDeath | null,
};

export type PlayerSpot = {
	name: string,
	uuid: string,
	dimension: string,
	x: number | null,
	y: number | null,
	z: number | null,
	savedAt: number,
	lastDeath: LastDeath | null,
};

export type PlayerStat = {
	key: string,
	value: number | null,
};

export type PlayerStatGroup = {
	id: string,
	entries: PlayerStat[],
};

export type PlayerTimes = {
	uuid: string,
	lastSeen: number,
	playSeconds: number | null,
};

export type PregenArea = {
	x: number,
	z: number,
	rx: number,
	rz: number,
	round: boolean,
};

export type PregenProgress = {
	world: string,
	state: string,
	percent: number | null,
	chunks: number,
	eta: string,
	rate: number | null,
	at: number,
	current: [number, number] | null,
	area: PregenArea | null,
};

export type PregenStatus = {
	ready: boolean,
	installed: boolean,
	available: boolean,
	worlds: string[],
	spawn: [number, number] | null,
	progress: PregenProgress | null,
};

export type ProcessDetails = {
	cores: (number | null)[],
	diskReadKib: number | null,
	diskWriteKib: number | null,
	processes: number,
	runSeconds: number,
	systemMemoryUsedMib: number,
	systemMemoryTotalMib: number,
	swapUsedMib: number,
	swapTotalMib: number,
};

export type ProjectDetail = {
	projectId: string,
	title: string,
	description: string,
	bodyHtml: string,
	iconUrl: string | null,
	gallery: GalleryItem[],
	categories: string[],
	loaders: string[],
	gameVersions: string[],
	downloads: number,
	followers: number,
	published: string,
	updated: string,
	license: string | null,
	sourceUrl: string | null,
	issuesUrl: string | null,
	wikiUrl: string | null,
	discordUrl: string | null,
	pageUrl: string,
	team: string[],
	clientSide: string,
	serverSide: string,
};

export type PropertyEntry = {
	key: string,
	value: string,
};

export type PropertyInfo = {
	key: string,
	value: string,
	kind: ValueKind,
	options: string[],
	min: number | null,
	max: number | null,
	common: boolean,
};

export type Proposal = {
	id: string,
	server: string,
	by: string,
	at: number | null,
	command: string,
	body: string,
	before: FileBefore[],
	state: string,
	reason?: string,
	file?: string | null,
};

export type ProposalTexts = {
	path: string,
	now: string | null,
	proposed: string | null,
};

export type ProxyBackend = {
	id: string,
	name: string,
	core: string,
	port: number,
	address: string,
	linked: boolean,
	state: string,
};

export type ProxyNetwork = {
	modern: boolean,
	first: string,
	proxyPort: number,
	backends: ProxyBackend[],
};

export type RelayState = {
	connected: boolean,
	players: { [key in string]: number },
	today: number | null,
	daily: number | null,
	perName: number,
	error: string,
	rate: number | null,
	rateLimit: number | null,
};

export type RemoteEntry = {
	name: string,
	path: string,
	directory: boolean,
	looksLikeServer: boolean,
};

export type RenameInstanceInput = {
	id: string,
	name: string,
};

export type Report = {
	id?: string,
	at: number,
	player: string,
	target: string,
	targetUuid?: string,
	reason: string,
	here?: Spot | null,
	there?: Spot | null,
	chat?: string[],
	settled?: boolean,
};

export type ResourceSample = {
	at: number,
	cpuPercent: number | null,
	memoryMib: number | null,
	tps: number | null,
};

export type ResourceSnapshot = {
	cpuPercent: number | null,
	memoryMib: number,
	diskFreeMib: number,
	diskTotalMib: number,
};

export type RewindEntry = RewindEntry_Serialize | RewindEntry_Deserialize;

export type RewindEntry_Deserialize = {
	id: string,
	at: number,
	path: string,
	kind: string,
	before: string | null,
	after: string | null,
	size: number,
	by?: string | null,
};

export type RewindEntry_Serialize = {
	id: string,
	at: number,
	path: string,
	kind: string,
	before: string | null,
	after: string | null,
	size: number,
	by?: string | null,
};

export type RewindVersions = {
	before: string | null,
	after: string | null,
	current: string | null,
};

export type RoleHolder = {
	name: string,
	via: string,
	team: string,
};

export type RoleView = {
	id: string,
	name: string,
	builtin: boolean,
	perms: string[],
	people: number,
	holders: RoleHolder[],
};

export type RollbackAsk = {
	world: string,
	player: string,
	from: number | null,
	to: number | null,
	area: [number, number, number, number, number, number] | null,
	items: boolean,
};

export type RollbackJob = {
	id?: string,
	kind?: string,
	what?: string,
	at?: number,
	by?: string,
	world?: string,
	player?: string,
	from?: number,
	to?: number,
	blocks?: number,
	items?: number,
	partial?: boolean,
	undone?: boolean,
};

export type RollbackResult = {
	id?: string,
	ready?: number,
	already?: number,
	changed?: number,
	missing?: number,
	items?: number,
	itemsLeft?: number,
	full?: boolean,
	skipped?: RollbackSkip[],
};

export type RollbackSkip = {
	x?: number,
	y?: number,
	z?: number,
	now?: string,
	target?: string,
};

export type RollbackState = {
	nonce?: number,
	step?: string,
	done?: number,
	total?: number,
	error?: string,
	result?: RollbackResult | null,
};

export type RunEntry = {
	at: number,
	kind: string,
	detail: string,
};

export type SavedThing = {
	uuid: string,
	kind: string,
	x: number | null,
	y: number | null,
	z: number | null,
	yaw: number | null,
	size: number | null,
	item: string | null,
	name: string | null,
};

export type Sending = {
	mode: string,
	port: number,
	address: string,
	required: boolean,
};

export type ServerCommand = {
	name: string,
	usage: string | null,
	from: string | null,
	args: string[],
};

export type ServerDb = {
	id: string,
	serverId: string,
	hostId?: string,
	database: string,
	username: string,
	address: string,
	port: number,
	sshHost?: string,
	remote: string,
	plain?: boolean,
};

export type ServerInstance = {
	id: string,
	name: string,
	path: string,
	core: string,
	version: string,
	launchMode?: string,
	serverJar: string | null,
	javaPath: string,
	maxMemoryMib: number,
	minMemoryMib?: number,
	jvmArgs: string,
	port: number,
	sortOrder?: number,
	group?: string,
	startWithApp?: boolean,
	crashRestart?: boolean,
	coreBuild?: string,
	createdAt: number,
	lastRunAt?: number,
	customCommand?: string,
	startScript?: string,
	startScriptHash?: string,
	remoteHost?: string,
	linked?: boolean,
	panelHost?: string,
	panelServer?: string,
	panelDaemon?: string,
	named?: boolean,
	memoryDefault?: boolean,
	jvmDefault?: boolean,
	testOf?: string,
};

export type ServerLogEvent = ServerLogEvent_Serialize | ServerLogEvent_Deserialize;

export type ServerLogEvent_Deserialize = {
	serverId: string,
	line: string,
	stream: string,
	noise?: boolean,
	ansi?: string,
	by?: string,
};

export type ServerLogEvent_Serialize = {
	serverId: string,
	line: string,
	stream: string,
	noise: boolean,
	ansi: string,
	by?: string,
};

export type ServerPerson = {
	name: string,
	role: string,
	online: boolean,
	here: boolean,
};

export type ServerStorage = {
	id: string,
	name: string,
	cache: number,
	backups: number,
	history: number,
	other: number,
};

export type SettingChange = {
	key: string,
	from: string,
	to: string,
};

export type SettingsImportPreview = {
	changes: SettingChange[],
	newServers: string[],
	skippedServers: number,
	newBookmarks: number,
	display: string,
};

export type SharePreview = {
	lines: number,
	masked: Masked,
	sample: string[],
};

export type SharedLists = {
	ban?: string[],
	whitelist?: string[],
};

export type Shot = {
	image: string,
	missing: boolean,
	plain: boolean,
	error: string,
};

export type ShotAsk = {
	id: string,
	server: string,
	world: string,
	area: [number, number, number, number, number, number],
	view: string,
	edits: BlockEdit[],
};

export type Side = { kind: "local" } | { kind: "ssh"; host_id: string } | { kind: "panel"; instance_id: string };

export type SignInResult = {
	state: string,
	suggested: string | null,
	reason: string | null,
};

export type SparkInfo = {
	available: boolean,
	bundled: boolean,
	installable: boolean,
	report: SparkReport | null,
};

export type SparkReport = {
	url: string,
	at: number,
};

export type Spot = {
	world: string,
	x: number,
	y: number,
	z: number,
};

export type SqliteFile = {
	path: string,
	sizeBytes: number,
	modifiedAt: number,
};

export type SqliteScan = {
	files: SqliteFile[],
	incomplete: boolean,
};

export type SshHost = {
	id: string,
	name: string,
	address: string,
	port?: number,
	username: string,
	auth?: string,
	keyPath?: string,
	fingerprint?: string,
	root?: string,
};

export type SshHostView = {
	hasSecret: boolean,
} & SshHost;

export type Step = {
	kind: string,
	command?: string,
	message?: string,
	backupScope?: string,
};

export type StorageItem = {
	id: string,
	name: string,
	note?: string,
	tags?: string[],
	versions: StorageVersion[],
	trashed?: boolean,
};

export type StorageUse = {
	servers: ServerStorage[],
	map: number,
	trash: number,
	chats: number,
	client: number,
};

export type StorageVersion = {
	n: number,
	size: number | null,
	by: string,
	at: number | null,
};

export type StorageView = {
	items: StorageItem[],
	used: number | null,
	limit: number | null,
};

export type StudioAsset = {
	folder: string,
	file: string,
	name: string,
	modified: number,
};

export type StudioAssetList = {
	assets: StudioAsset[],
	pack: PackInfo | null,
};

export type StudioAssets = {
	version: string,
	ready: boolean,
};

export type StudioBundleAsset = {
	folder: string,
	name: string,
};

export type StudioBundleInfo = {
	name: string,
	path: string,
	bytes: number,
	resources: StudioRef[],
	assets: StudioBundleAsset[],
	also: StudioRef[],
	missing: string[],
	skipped: string[],
	applied: boolean,
};

export type StudioBundlePeek = {
	name: string,
	made: number,
	resources: StudioRef[],
	assets: StudioBundleAsset[],
	clashes: string[],
	problems: string[],
};

export type StudioExpansion = {
	folder: string,
	owner: string,
	actions: StudioExpansionStep[],
	conditions: StudioExpansionStep[],
	triggers: StudioExpansionTrigger[],
	placeholders: StudioExpansionPlaceholder[],
	problems: string[],
	live: boolean,
};

export type StudioExpansionField = {
	key: string,
	label: string,
	type: string,
	default: string,
	choices: string[],
};

export type StudioExpansionPlaceholder = {
	key: string,
	label: string,
	registered: boolean,
};

export type StudioExpansionStep = {
	type: string,
	label: string,
	fields: StudioExpansionField[],
	registered: boolean,
};

export type StudioExpansionTrigger = {
	event: string,
	label: string,
	vars: string[],
	registered: boolean,
};

export type StudioFile = {
	text: string,
	hash: string,
};

export type StudioOverlap = {
	plugin: string,
	file: string,
	kinds: string[],
};

export type StudioOverview = {
	supported: boolean,
	root: string,
	kinds: string[],
	hasStatus: boolean,
	on: boolean,
	addonVersion: string,
	statusAt: number | null,
	resources: StudioResource[],
	off: string[],
	overlaps: StudioOverlap[],
};

export type StudioRef = {
	kind: string,
	id: string,
};

export type StudioResource = {
	kind: string,
	id: string,
	enabled: boolean,
	error: string,
	seen: boolean,
	modified: number | null,
};

export type StudioSaved = {
	hash: string,
	applied: boolean,
};

export type StudioStructureInfo = {
	blocks: number,
	size: [number, number, number],
};

export type StudioSyncTarget = {
	id: string,
	name: string,
	core: string,
	network: boolean,
};

export type SurfaceTile = {
	step: number,
	heights: string,
	colors: string,
};

export type SyncLink = {
	id: string,
	source: string,
	target: string,
	auto: boolean,
	mirrorDeletes: boolean,
	afterCommand: string,
	lastAt: number,
	lastNote: string,
};

export type TablePage = {
	columns: string[],
	rows: ((string | null)[])[],
	more: boolean,
};

export type Task = {
	id: string,
	name: string,
	enabled?: boolean,
	serverId?: string,
	kind: string,
	command?: string,
	message?: string,
	schedule: string,
	intervalMinutes?: number,
	dailyTime?: string,
	lastRunAt?: number,
	weekdays?: number[],
	warnMinutes?: number,
	warnAt?: number[],
	warnStyle?: string,
	finalMessage?: string,
	timeWords?: string[],
	lastResult?: string,
	lastOk?: boolean,
	backupScope?: string,
	backupPaths?: string[],
	onlyWhenRunning?: boolean,
	keepCount?: number,
	whenKind?: string,
	whenMinutes?: number,
	whenTps?: number | null,
	whenText?: string,
	whenGapMinutes?: number,
	then?: Step[],
};

export type TeamLink = {
	team: string,
	servers: TeamServerLink[],
	people?: TeamPersonRole[],
};

export type TeamLogEntry = {
	at: number | null,
	who: string,
	via: string,
	device: string,
	server: string,
	command: string,
	detail: string,
	ok: boolean,
	error: string,
	count?: number,
	lastAt?: number | null,
};

export type TeamPersonRole = {
	handle: string,
	role: string,
};

export type TeamServerLink = {
	instance: string,
	id: string,
	adminOnly?: boolean,
	agents?: boolean,
	agentPeople?: string[],
	proposals?: boolean,
};

export type TerrainState = {
	on: boolean,
	busy: boolean,
	sizeMib: number | null,
};

export type TestRun = {
	rule: string,
	matched: boolean,
	passed: boolean,
	ran: string[],
};

export type TextureAnimation = {
	frametime: number,
	interpolate: boolean,
	width: number,
	height: number,
	frames: TextureFrame[],
};

export type TextureFrame = {
	index: number,
	time: number,
};

export type ThingArea = {
	world: string,
	x0: number,
	z0: number,
	x1: number,
	z1: number,
	past?: string,
};

export type TickSpread = {
	p50: number | null,
	p95: number | null,
	max: number | null,
	samples: number,
};

export type TimelineEvent = {
	time: string,
	kind: string,
	player: string,
	text: string,
};

export type TpsSnapshot = {
	tps: number | null,
	mspt: number | null,
	updatedAt: number,
	heapMib: number | null,
};

export type TransferResult = {
	sent: number,
	skipped: number,
	failed: number,
	cancelled: boolean,
	errors: string[],
};

export type TrashEntry = {
	id: string,
	name: string,
	originalPath: string,
	trashPath: string,
	deletedAt: number,
	instance?: ServerInstance | null,
};

export type TrashFile = {
	stored: string,
	name: string,
	cameFrom: string,
	sizeBytes: number,
	at: number,
	directory: boolean,
};

export type TrialChange = {
	path: string,
	kind: string,
	what: string,
	both: boolean,
	picked: boolean,
};

export type TrialMade = {
	server: InstanceView,
	paused: Paused[],
	leftOut: number,
};

export type TrialState = {
	sourceName: string,
	sourceRunning: boolean,
	paused: Paused[],
	changes: TrialChange[],
	version: string | null,
};

export type TrimReport = {
	regions: number,
	chunks: number,
	removed: number,
	bytesBefore: number | null,
	bytesAfter: number | null,
	applied: boolean,
	backup: string,
};

export type UpdateIssue = {
	kind: string,
	project: string,
};

export type UpgradeHistoryEntry = {
	serverId: string,
	fromVersion: string,
	toVersion: string,
	previousJar: string,
	createdAt: number,
	fromCore: string | null,
	toCore: string | null,
	fromBuild?: string,
};

export type UpgradeInput = {
	id: string,
	targetVersion: string,
	targetBuild?: string | null,
	skipBackup?: boolean,
	targetCore?: string | null,
};

export type UploadFile = {
	name: string,
	data: string,
};

export type ValueKind = "toggle" | "number" | "choice" | "text";

export type VpsTunnel = {
	host: string,
	port: number,
	running: boolean,
	connected: boolean,
	address: string,
	error: string,
};

export type Waiting = {
	id: string,
	replaces?: string,
	fileName: string,
	displayName: string,
	fromVersion?: string,
	toVersion?: string,
	staged: string,
	queuedAt: number,
	source: string,
	action?: string,
	detail?: string,
};

export type WatchBlock = {
	seq: number | null,
	at: number | null,
	player: string,
	world: string,
	x: number,
	y: number,
	z: number,
	place: boolean,
	to: string,
};

export type WatchBoss = {
	name: string,
	color: string,
	progress: number | null,
};

export type WatchChat = {
	seq: number | null,
	at: number | null,
	player: string,
	text: string,
};

export type WatchChunk = {
	seq: number | null,
	world: string,
	x: number,
	z: number,
};

export type WatchEffect = {
	id: string,
	level: number | null,
	seconds: number | null,
};

export type WatchItem = {
	id: string,
	count: number | null,
	left: number | null,
	glint: boolean,
	name: string,
};

export type WatchPlayer = {
	name: string,
	uuid: string,
	world: string,
	x: number | null,
	y: number | null,
	z: number | null,
	yaw: number | null,
	pitch: number | null,
	body: number | null,
	swing: number | null,
	sneak: boolean,
	pose: string | null,
	bed: number | null,
	hand: string | null,
	wear: string | null,
	dead: boolean,
};

export type WatchScreen = {
	title: string,
	kind: string,
	slots: (WatchItem | null)[],
	own: (WatchItem | null)[],
	cursor: WatchItem | null,
};

export type WatchSound = {
	seq: number | null,
	uuid: string,
	id: string,
	volume: number | null,
	pitch: number | null,
	spot: WatchSpot | null,
	entity: number | null,
};

export type WatchSpot = {
	x: number | null,
	y: number | null,
	z: number | null,
};

export type WatchState = {
	at: number | null,
	players: WatchPlayer[],
	blocks: WatchBlock[],
	times: { [key in string]: number | null },
	things: WatchThing[],
	chats: WatchChat[],
	storms: string[],
	views: WatchView[],
	sounds: WatchSound[],
	fresh: WatchChunk[],
};

export type WatchThing = {
	id: number | null,
	uuid: string,
	kind: string,
	group: string,
	world: string,
	x: number | null,
	y: number | null,
	z: number | null,
	yaw: number | null,
	width: number | null,
	height: number | null,
	item: string | null,
	name: string | null,
	pose: string | null,
	bed: number | null,
	hand: string | null,
	wear: string | null,
	dead: boolean,
};

export type WatchView = {
	uuid: string,
	mode: string,
	health: number | null,
	maxHealth: number | null,
	absorption: number | null,
	food: number | null,
	armor: number | null,
	air: number | null,
	maxAir: number | null,
	level: number | null,
	xp: number | null,
	selected: number | null,
	slots: (WatchItem | null)[],
	offhand: WatchItem | null,
	effects: WatchEffect[],
	bosses: WatchBoss[],
	action: string,
	title: string,
	subtitle: string,
	screen: WatchScreen | null,
	driven: number | null,
	driveEnd: string,
	hands: boolean,
};

export type WebAccountView = {
	name: string,
	role: string,
	servers: string[],
};

export type WebPanelView = {
	on: boolean,
	port: number,
	key: string,
	address: string,
	accounts: number,
	viewers: number,
	direct: boolean,
	https: boolean,
	bind: string,
	fingerprint: string,
};

export type WebhookInfo = {
	set: boolean,
	hint: string,
	events: string[],
	servers: string[],
};

export type Window = {
	usedPercent: number | null,
	windowDurationMins: number | null,
	resetsAt: number | null,
};

export type WorldEntry = {
	name: string,
	sizeMib: number | null,
	modifiedAt: number,
	hasLevelData: boolean,
	realm: string,
	world: string,
	insideParent: boolean,
};

export type WorldSettings = {
	levelName: string,
	seed: string,
	difficulty: number,
	hardcore: boolean,
	spawn: [number, number, number],
	lastPlayed: number,
	gameRules: GameRule[],
};

export type WorldSettingsInput = {
	id: string,
	world: string,
	difficulty: number | null,
	hardcore: boolean | null,
	spawn: [number, number, number] | null,
	gameRules?: GameRule[],
};

export type WorldgenPreview = {
	size: number,
	step: number,
	sea: number,
	heights: number[],
	tops: number[],
	blocks: string[],
	biomes: number[],
	biomeNames: string[],
	vanilla: boolean,
	problems: string[],
};

