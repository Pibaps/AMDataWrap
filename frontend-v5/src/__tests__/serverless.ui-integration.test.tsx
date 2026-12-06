import "fake-indexeddb/auto";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SharedCachePanel } from "../components/SharedCachePanel";
import { serverlessDb } from "../serverless/db";
import { handleServerlessApi, installServerlessTransport } from "../serverless/router";
import { BehaviorPage } from "../views/pages/BehaviorPage";
import { OverviewPage } from "../views/pages/OverviewPage";
import { SciencePage } from "../views/pages/SciencePage";

describe("Serverless React UI Integration (Zero Backend)", () => {
  beforeAll(() => {
    installServerlessTransport();
  });

  beforeEach(async () => {
    await serverlessDb.resetAll();
    await handleServerlessApi("/api/demo/load", { method: "POST" });
  });

  it("renders OverviewPage directly from the serverless engine with real KPIs and artists", async () => {
    render(<OverviewPage />);
    await waitFor(() => {
      expect(screen.getAllByText(/Daft Punk|Pink Floyd|Kendrick Lamar|Stromae|Miles Davis|Tame Impala/i).length).toBeGreaterThan(0);
    });
  });

  it("renders SciencePage with Eddington, Lorenz, Shannon, Survival & Camelot data", async () => {
    render(<SciencePage />);
    await waitFor(() => {
      expect(screen.getByText(/Science musicale/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Entropie de Shannon/i).length).toBeGreaterThan(0);
    });
  });

  it("renders BehaviorPage with end reasons and loops from serverless IndexedDB", async () => {
    render(<BehaviorPage />);
    await waitFor(() => {
      expect(screen.getAllByText(/Fin naturelle|Skip|boucle|Comportement/i).length).toBeGreaterThan(0);
    });
  });

  it("renders SharedCachePanel button for Cloudflare R2 configuration", () => {
    render(<SharedCachePanel />);
    expect(screen.getByRole("button", { name: /Cache partagé/i })).toBeInTheDocument();
  });

  it("intercepts XMLHttpRequest POST /api/v4/import (HubPage upload path) without hitting network", async () => {
    const csv = [
      "Song Name,Artist Name,Album Name,Event Start Timestamp,Play Duration Milliseconds,Media Duration In Milliseconds",
      "Get Lucky,Daft Punk,Random Access Memories,2024-05-01T18:30:00Z,369000,369000",
    ].join("\n");
    const fd = new FormData();
    fd.append("file", new File([csv], "Apple Music Play Activity.csv", { type: "text/csv" }));
    fd.append("provider", "apple_music");

    const result = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/v4/import");
      xhr.onload = () => resolve({ status: xhr.status, body: JSON.parse(xhr.responseText) });
      xhr.onerror = () => reject(new Error("XHR error"));
      xhr.send(fd);
    });

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(result.body.inserted).toBe(1);
  });
});
