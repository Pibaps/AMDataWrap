/// <reference types="vite/client" />
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { isStandaloneMode } from "./serverless/config";
import { installServerlessTransport } from "./serverless/router";

if (isStandaloneMode()) {
  installServerlessTransport();
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const swUrl = `${import.meta.env.BASE_URL || "/"}sw.js`;
    navigator.serviceWorker.register(swUrl).catch(() => {
      // Ignore SW registration errors in non-secure contexts
    });
  });
}
