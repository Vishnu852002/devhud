import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  MessageSquare,
  Bell,
  MousePointerClick,
  Settings,
  Power,
} from "lucide-react";

export function TrayMenuView() {
  const [clickThrough, setClickThrough] = useState(false);

  const run = (action: string) => {
    if (action === "click_through") {
      setClickThrough((v) => !v);
    }
    invoke("tray_action", { action }).catch(() => {});
  };

  return (
    <div className="tray-root">
      <div className="tray-menu" role="menu" aria-label="devhud tray menu">
        <button
          type="button"
          className="tray-item"
          role="menuitem"
          onClick={() => run("quick_reply")}
        >
          <MessageSquare size={14} className="tray-icon" />
          <span className="tray-label">Quick Reply</span>
          <span className="tray-kbd">Alt+G</span>
        </button>

        <button
          type="button"
          className="tray-item"
          role="menuitem"
          onClick={() => run("test_alert")}
        >
          <Bell size={14} className="tray-icon" />
          <span className="tray-label">Send Test Alert</span>
        </button>

        <button
          type="button"
          className={`tray-item ${clickThrough ? "is-checked" : ""}`}
          role="menuitemcheckbox"
          aria-checked={clickThrough}
          onClick={() => run("click_through")}
        >
          <MousePointerClick size={14} className="tray-icon" />
          <span className="tray-label">Click-Through Mode</span>
          {clickThrough && <span className="tray-dot" />}
        </button>

        <button
          type="button"
          className="tray-item"
          role="menuitem"
          onClick={() => run("settings")}
        >
          <Settings size={14} className="tray-icon" />
          <span className="tray-label">Settings...</span>
        </button>

        <div className="tray-sep" />

        <button
          type="button"
          className="tray-item is-danger"
          role="menuitem"
          onClick={() => run("quit")}
        >
          <Power size={14} className="tray-icon" />
          <span className="tray-label">Quit devhud</span>
        </button>
      </div>
    </div>
  );
}
