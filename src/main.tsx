import React from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App.js";
import { fixtureMapSource } from "./map-sources/fixtures.js";
import { handedMapEnabled, handedMapHostForWindow, createHandedMapSource } from "./map-sources/handed.js";
import { tauriMapSource } from "./map-sources/tauri.js";
import "@xyflow/react/dist/style.css";
import "./style.css";

const root = document.getElementById("root");
if (root === null) throw new Error("The root element is missing.");

// The embed build (`npm run build:embed`) takes its map from the page that frames it.
const browserMapSource = handedMapEnabled(import.meta.env.VITE_HANDED_MAP)
  ? createHandedMapSource(handedMapHostForWindow(window))
  : fixtureMapSource;

createRoot(root).render(
  <React.StrictMode>
    <App mapSource={isTauri() ? tauriMapSource : browserMapSource} />
  </React.StrictMode>,
);
