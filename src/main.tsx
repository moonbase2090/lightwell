import React from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App.js";
import { handedMapHostForWindow, createHandedMapSource } from "./map-sources/handed.js";
import { tauriMapSource } from "./map-sources/tauri.js";
import "@xyflow/react/dist/style.css";
import "./style.css";

const root = document.getElementById("root");
if (root === null) throw new Error("The root element is missing.");

// The embed build (`npm run build:embed`) takes its map from the page that frames it. The build
// replaces the flag with a constant, so the preview maps are left out of that bundle entirely.
const browserMapSource = import.meta.env.VITE_HANDED_MAP === "true"
  ? createHandedMapSource(handedMapHostForWindow(window))
  : (await import("./map-sources/fixtures.js")).fixtureMapSource;

createRoot(root).render(
  <React.StrictMode>
    <App mapSource={isTauri() ? tauriMapSource : browserMapSource} />
  </React.StrictMode>,
);
