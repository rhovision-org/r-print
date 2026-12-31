import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../lib/api-context";
import { FixtureApi, FIXTURE_ARTICLE_URI, FIXTURE_PUBLICATION_URI } from "../lib/fixture-api";
import { SessionProvider } from "../lib/session";
import { SettingsProvider, defaultSettings } from "../lib/settings";
import { AppRoutes } from "../routes";

function renderAt(path: string, api = new FixtureApi()) {
  return render(
    <SettingsProvider initial={{ ...defaultSettings(), mode: "fixture" }}>
      <SessionProvider bridge={null}>
        <ApiProvider api={api}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
          </MemoryRouter>
        </ApiProvider>
      </SessionProvider>
    </SettingsProvider>,
  );
}

describe("Publication screen", () => {
  it("renders the charter, roster and the fixture banner", async () => {
    renderAt(`/publication/${encodeURIComponent(FIXTURE_PUBLICATION_URI)}`);
    expect(await screen.findByText("pub:kindling")).toBeInTheDocument();
    expect(screen.getAllByText(/Fixture mode/).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Fact-checker/)).toBeInTheDocument();
    expect(await screen.findByText(/platform PrintAdmin fallback/)).toBeInTheDocument();
  });

  it("renders the current snapshot without redundant charter or roster reads", async () => {
    const api = new FixtureApi();
    const expected = await api.publicationInfo(FIXTURE_PUBLICATION_URI);
    if (!expected.ok) throw new Error("fixture publication unavailable");
    const writer = Object.entries(expected.value.members).find(([, member]) => member.role === "writer");
    expect(writer).toBeDefined();
    const info = vi.spyOn(api, "publicationInfo");
    const charter = vi.spyOn(api, "publicationCharter").mockRejectedValue(new Error("429"));
    const roster = vi.spyOn(api, "publicationMembers").mockRejectedValue(new Error("429"));

    renderAt(`/publication/${encodeURIComponent(FIXTURE_PUBLICATION_URI)}`, api);
    const rows = await screen.findAllByTestId("member-row");
    const row = rows.find((candidate) => candidate.getAttribute("data-member-id") === writer?.[0]);
    expect(row).toBeInTheDocument();
    expect(row).toHaveAttribute("data-role", "writer");
    // The screen and its unchanged PublicationAdminForm each request info.
    await waitFor(() => expect(info).toHaveBeenCalledTimes(2));
    expect(charter).not.toHaveBeenCalled();
    expect(roster).not.toHaveBeenCalled();
  });

  it("renders a typed pause form and disables it in fixture mode", async () => {
    renderAt(`/publication/${encodeURIComponent(FIXTURE_PUBLICATION_URI)}`);
    expect(await screen.findByText("Pause or resume")).toBeInTheDocument();
    expect(
      screen.getAllByText(/Fixture mode: this form is typed/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
  });
});

describe("Article screen", () => {
  it("shows the optional r-gen links", async () => {
    renderAt(`/article/${encodeURIComponent(FIXTURE_ARTICLE_URI)}`);
    expect(await screen.findByText(/Optional knowledge links/)).toBeInTheDocument();
    expect((await screen.findAllByText(/K-Asset gate/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/K-Asset/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/correction/).length).toBeGreaterThan(0);
  });
});
