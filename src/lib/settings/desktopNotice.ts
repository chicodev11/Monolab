import { sendNotification } from "@tauri-apps/plugin-notification";
import { isQuiet, quietHours } from "./prefs";

export function tellDesktop(notice: { title: string; body: string }) {
  if (!isQuiet(quietHours.read(), new Date())) sendNotification(notice);
}
