import { execSync } from "node:child_process";
import { BASE, ensureTestServer, makeTestProfile, panelAnswers, startApp } from "./app";

export default async function globalSetup() {
  if (await panelAnswers()) {
    throw new Error(`Something already answers on ${BASE}. Turn off the web panel in the other Monolab first.`);
  }
  execSync("npm run build", { stdio: "inherit" });
  makeTestProfile();
  await startApp();
  await ensureTestServer();
}
