import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { TrayMenuView } from "./TrayMenuView";
import "./App.css";

const isTrayView =
  new URLSearchParams(window.location.search).get("view") === "tray";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isTrayView ? <TrayMenuView /> : <App />}
  </React.StrictMode>,
);
