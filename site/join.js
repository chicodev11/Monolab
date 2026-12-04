// The friend invite page (F6). The app puts the invite after # as base64url JSON, so it stays in the browser.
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
  const loader = LOADERS[String(data.l ?? "").toLowerCase()];
  if (loader) {
    const [before, after] = words.step2.split("{0}");
    steps.append(el("li", {}, before, el("a", { href: loader[1], textContent: loader[0], rel: "noopener" }), after));
  }
  const mods = Array.isArray(data.m) ? data.m.filter((one) => Array.isArray(one) && typeof one[0] === "string").slice(0, 300) : [];
  if (mods.length) {
    const list = el("ul", { className: "join-mods" });
    for (const [file, id] of mods) {
      const label = file.replace(/[.]jar$/i, "").slice(0, 80);
      const safe = typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : "";
      const href = !safe ? "" : /^[0-9]+$/.test(safe) ? "https://www.curseforge.com/projects/" + safe : "https://modrinth.com/project/" + safe;
      list.append(el("li", {}, href ? el("a", { href, textContent: label, rel: "noopener" }) : label));
    }
    steps.append(el("li", {}, say("step3"), list));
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
