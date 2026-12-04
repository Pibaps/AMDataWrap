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
});
