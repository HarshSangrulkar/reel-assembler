import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";

export const Route = createFileRoute("/settings")({
  head: () => ({ meta: [{ title: "Settings — Reel Builder AI" }] }),
  component: Settings,
});

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / Pause"],
  ["S", "Set Start"],
  ["E", "Set End"],
  ["A", "Add Clip"],
  ["← / →", "Frame step (0.03s)"],
  ["Delete", "Delete selected clip"],
  ["Ctrl+S", "Save project"],
];

function Settings() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-2xl px-6 py-12">
        <Link to="/" className="mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon className="h-4 w-4" /> Back
        </Link>
        <h1 className="mb-1 text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mb-8 text-sm text-muted-foreground">Defaults and keyboard shortcuts.</p>

        <div className="mb-6 space-y-3 rounded-2xl border border-border bg-card p-6">
          <Row k="Default Resolution" v="1080 × 1920" />
          <Row k="Default FPS" v="30" />
          <Row k="Theme" v="Dark" />
          <Row k="Storage" v="Local (IndexedDB)" />
        </div>

        <h2 className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Keyboard Shortcuts
        </h2>
        <div className="divide-y divide-border rounded-2xl border border-border bg-card">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between px-5 py-3">
              <span className="text-sm text-muted-foreground">{v}</span>
              <kbd className="rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs">
                {k}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-muted-foreground">{k}</span>
      <span className="text-sm">{v}</span>
    </div>
  );
}