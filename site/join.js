import { changes, curseManifest, fetchAll, lookUp, mrpackIndex, zip } from "./pack.js";

const ko = (navigator.languages?.[0] ?? navigator.language ?? "").toLowerCase().startsWith("ko");
const words = ko
  ? {
      title: "{0}에 초대받았어요",
      lede: "아래 순서대로 하면 같이 놀 수 있어요.",
      broken: "초대 링크가 잘렸어요. 링크 전체를 다시 받아주세요.",
      step1: "마인크래프트 Java 에디션 {0} 버전으로 실행하세요.",
      step1any: "마인크래프트 Java 에디션을 실행하세요.",
      step2: "{0}를 설치하세요.",
      step3: "아래 모드를 mods 폴더에 넣으세요.",
      step4: "멀티플레이 → 서버 추가에 이 주소를 넣으세요.",
      copy: "복사",
      copied: "복사됨",
      legal: "마인크래프트 공식 제품이 아니에요. Mojang 또는 Microsoft와 관련이 없어요.",
      server: "서버",
      pick: "모드 {0}개를 한 번에 설치하세요. 쓰는 런처를 고르세요.",
      loading: "모드 정보를 가져오는 중이에요…",
      failed: "모드 정보를 가져오지 못했어요. 잠시 뒤 페이지를 새로고침하세요.",
      damaged: "다 받지 못했어요. 다시 눌러주세요.",
      progress: "모드를 받는 중 {0}",
      modrinth: "Modrinth App · Prism",
      curse: "CurseForge",
      other: "다른 런처",
      modrinthHow: "받은 .mrpack 파일을 런처에서 가져오기(Import)로 열고, 만들어진 프로필을 실행하세요.",
      curseHow: "CurseForge에서 Create Custom Profile → Import로 받은 .zip을 고르고, 만들어진 프로필을 실행하세요.",
      otherHow: "런처가 .mrpack 가져오기를 지원하면 왼쪽 버튼이 더 쉬워요. 아니라면 {0}을(를) 먼저 설치하고, 받은 .zip을 풀어 나온 파일을 mods 폴더에 넣으세요.",
      byHand: "아래 모드는 Modrinth에 없어서 직접 받아야 해요. 서버 주인에게 물어보면 가장 정확해요.",
      changed: "지난번에 본 뒤로 모드가 바뀌었어요. 아래에서 다시 받으세요.",
      added: "추가: {0}",
      gone: "빠짐: {0}",
      list: "들어 있는 모드 보기",
    }
  : {
      title: "You're invited to {0}",
      lede: "Follow these steps to play together.",
      broken: "This invite link is cut off. Ask for the whole link again.",
      step1: "Open Minecraft Java Edition {0}.",
      step1any: "Open Minecraft Java Edition.",
      step2: "Install {0}.",
      step3: "Put these mods in your mods folder.",
      step4: "In Multiplayer → Add Server, enter this address.",
      copy: "Copy",
      copied: "Copied",
      legal: "Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.",
      server: "the server",
      pick: "Install {0} mods in one go. Pick your launcher.",
      loading: "Looking up the mods…",
      failed: "Couldn't look up the mods. Reload the page in a moment.",
      damaged: "The download didn't finish. Press the button again.",
      progress: "Downloading mods {0}",
      modrinth: "Modrinth App · Prism",
      curse: "CurseForge",
      other: "Another launcher",
      modrinthHow: "Import the .mrpack file in your launcher, then play the profile it makes.",
      curseHow: "In CurseForge, choose Create Custom Profile → Import and pick the .zip, then play the profile it makes.",
      otherHow: "If your launcher can import .mrpack files, the first button is easier. If not, install {0} first, then unzip the file into your mods folder.",
      byHand: "These mods aren't on Modrinth, so you need to get them yourself. The server's owner knows best which file to use.",
      changed: "The mods changed since you were last here. Download them again below.",
      added: "Added: {0}",
      gone: "Removed: {0}",
      list: "See the mods inside",
    };
const say = (key, arg = "") => words[key].replace("{0}", arg);
document.documentElement.lang = ko ? "ko" : "en";
document.getElementById("join-legal").textContent = say("legal");

const LOADERS = {
  fabric: ["Fabric", "https://fabricmc.net/use/installer/"],
  quilt: ["Quilt", "https://quiltmc.org/en/install/"],
  neoforge: ["NeoForge", "https://neoforged.net/"],
  forge: ["Forge", "https://files.minecraftforge.net/"],
};

function read() {
  try {
    const raw = location.hash.slice(1).replace(/-/g, "+").replace(/_/g, "/");
    const text = new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)));
    const data = JSON.parse(text);
    return typeof data?.a === "string" && data.a ? data : null;
  } catch {
    return null;
  }
}

function el(tag, props = {}, ...kids) {
  const one = document.createElement(tag);
  Object.assign(one, props);
  for (const kid of kids) one.append(kid);
  return one;
}

function save(blob, file) {
  const url = URL.createObjectURL(blob);
  el("a", { href: url, download: file }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function packStep(info, ids, loader, packable) {
  const status = el("p", { className: "join-status", textContent: say("loading") });
  status.setAttribute("role", "status");
  const step = el("li", {}, say("pick", ids.length), status);
  const file = info.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_");
  void lookUp(ids).then(
    (files) => {
      status.textContent = "";
      const news = seenBefore(files);
      if (news) step.prepend(news);
      const how = el("p", { className: "join-how" });
      const buttons = el("div", { className: "join-packs" });
      const add = (label, make, text) => {
        const button = el("button", { type: "button", className: "button", textContent: label });
        button.addEventListener("click", async () => {
          for (const one of buttons.children) one.disabled = true;
          how.textContent = text;
          try {
            await make();
            status.textContent = "";
          } catch {
            status.textContent = say("damaged");
          }
          for (const one of buttons.children) one.disabled = false;
        });
        buttons.append(button);
      };
      const jars = () => fetchAll(files, (done, all) => (status.textContent = say("progress", `${done}/${all}`)));
      if (packable) {
        add(say("modrinth"), () => save(zip([["modrinth.index.json", JSON.stringify(mrpackIndex(info, files))]]), `${file}.mrpack`), say("modrinthHow"));
        add(
          say("curse"),
          async () => {
            const got = await jars();
            save(zip([["manifest.json", JSON.stringify(curseManifest(info))], ...got.map(([one, body]) => [`overrides/mods/${one}`, body])]), `${file}.zip`);
          },
          say("curseHow"),
        );
      }
      add(say("other"), async () => save(zip(await jars()), `${file}-mods.zip`), say("otherHow", loader[0]));
      const names = el("ul", { className: "join-mods" }, ...files.map((one) => el("li", { textContent: one.name.replace(/[.]jar$/i, "") })));
      step.append(buttons, how, el("details", {}, el("summary", { textContent: say("list") }), names));
    },
    () => (status.textContent = say("failed")),
  );
  return step;
}

function seenBefore(files) {
  const key = "join:" + data.a;
  const now = files.map((one) => [one.project + one.sha1.slice(0, 8), one.name.replace(/[.]jar$/i, "")]);
  let before;
  try {
    before = JSON.parse(localStorage.getItem(key) ?? "null");
    localStorage.setItem(key, JSON.stringify(now));
  } catch {
    return null;
  }
  if (!Array.isArray(before)) return null;
  const { added, gone } = changes(before, now);
  if (!added.length && !gone.length) return null;
  const line = (which, list) => (list.length ? [el("small", { textContent: say(which, list.slice(0, 12).join(", ")) })] : []);
  return el("div", { className: "join-news" }, el("strong", { textContent: say("changed") }), ...line("added", added), ...line("gone", gone));
}

const data = read();
const box = document.getElementById("join");
const name = typeof data?.n === "string" && data.n ? data.n.slice(0, 64) : say("server");
document.getElementById("join-title").textContent = say("title", name);
document.title = "Monolab: " + say("title", name);
if (!data) {
  document.getElementById("join-lede").textContent = say("broken");
} else {
  document.getElementById("join-lede").textContent = say("lede");
  const steps = el("ol", { className: "join-steps" });
  const version = typeof data.v === "string" ? data.v.slice(0, 32) : "";
  steps.append(el("li", { textContent: version ? say("step1", version) : say("step1any") }));
  const loaderId = String(data.l ?? "").toLowerCase();
  const loader = LOADERS[loaderId];
  const ids = typeof data.p === "string" ? [...new Set(data.p.split("."))].filter((one) => /^[A-Za-z0-9]{6,12}$/.test(one)).slice(0, 500) : [];
  const loaderVersion = typeof data.lv === "string" && /^[A-Za-z0-9.+_-]{1,40}$/.test(data.lv) ? data.lv : "";
  const packable = loader && ids.length > 0 && loaderVersion && version;
  if (loader && !packable) {
    const [before, after] = words.step2.split("{0}");
    steps.append(el("li", {}, before, el("a", { href: loader[1], textContent: loader[0], rel: "noopener" }), after));
  }
  if (loader && ids.length) steps.append(packStep({ name, version, loader: loaderId, loaderVersion }, ids, loader, packable));
  const mods = Array.isArray(data.m) ? data.m.filter((one) => Array.isArray(one) && typeof one[0] === "string").slice(0, 300) : [];
  if (mods.length) {
    const list = el("ul", { className: "join-mods" });
    for (const [file, id] of mods) {
      const label = file.replace(/[.]jar$/i, "").slice(0, 80);
      const safe = typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : "";
      const words = encodeURIComponent(label.split(/[-_ ]/)[0]);
      const href = !safe
        ? "https://www.curseforge.com/minecraft/search?class=mc-mods&search=" + words
        : /^[0-9]+$/.test(safe)
          ? "https://www.curseforge.com/projects/" + safe
          : "https://modrinth.com/project/" + safe;
      list.append(el("li", {}, el("a", { href, textContent: label, rel: "noopener" })));
    }
    steps.append(el("li", {}, say(ids.length ? "byHand" : "step3"), list));
  }
  const address = data.a.slice(0, 120);
  const code = el("code", { textContent: address });
  const copy = el("button", { type: "button", className: "button", textContent: say("copy") });
  copy.addEventListener("click", () => {
    navigator.clipboard?.writeText(address).then(() => {
      copy.textContent = say("copied");
      setTimeout(() => (copy.textContent = say("copy")), 1400);
    });
  });
  steps.append(el("li", {}, say("step4"), el("div", { className: "join-address" }, code, copy)));
  box.append(steps);
}
