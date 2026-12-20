import { useEffect, useState } from "react";

export function useShift() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const read = (event: KeyboardEvent | PointerEvent) => setHeld(event.type === "keyup" && "key" in event && event.key === "Shift" ? false : event.shiftKey);
    const drop = () => setHeld(false);
    window.addEventListener("keydown", read);
    window.addEventListener("keyup", read);
    window.addEventListener("pointermove", read);
    window.addEventListener("blur", drop);
    return () => {
      window.removeEventListener("keydown", read);
      window.removeEventListener("keyup", read);
      window.removeEventListener("pointermove", read);
      window.removeEventListener("blur", drop);
    };
  }, []);
  return held;
}
