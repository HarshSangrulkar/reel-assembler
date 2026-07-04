import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { FilmIcon, PlusIcon, SettingsIcon, TrashIcon } from "lucide-react";
import { deleteProject, listProjects, type ProjectMeta } from "@/lib/db";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const [projects, setProjects] = useState<ProjectMeta[] | null>(null);
  const nav = useNavigate();

  async function refresh() {
    setProjects(await listProjects());
  }
  useEffect(() => {
    refresh();
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl px-6 py-16">
        <header className="mb-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-primary/15 text-primary">
              <FilmIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Reel Builder AI</h1>
              <p className="text-xs text-muted-foreground">Assemble reels. Skip the timeline.</p>
            </div>
          </div>
          <Link to="/settings">
            <Button variant="ghost" size="icon">
              <SettingsIcon className="h-4 w-4" />
            </Button>
          </Link>
        </header>

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            onClick={() => nav({ to: "/new" })}
            className="group flex flex-col items-start gap-3 rounded-2xl border border-border bg-card p-6 text-left transition hover:border-primary/60 hover:bg-card/80"
          >
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary text-primary-foreground">
              <PlusIcon className="h-5 w-5" />
            </div>
            <div>
              <div className="font-medium">Create New Reel</div>
              <div className="text-sm text-muted-foreground">Start a fresh project.</div>
            </div>
          </button>
          <Link
            to="/settings"
            className="group flex flex-col items-start gap-3 rounded-2xl border border-border bg-card p-6 transition hover:border-primary/60 hover:bg-card/80"
          >
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-secondary text-secondary-foreground">
              <SettingsIcon className="h-5 w-5" />
            </div>
            <div>
              <div className="font-medium">Settings</div>
              <div className="text-sm text-muted-foreground">Defaults & shortcuts.</div>
            </div>
          </Link>
        </div>

        <section className="mt-12">
          <h2 className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Open Existing Reel
          </h2>
          {projects === null ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : projects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No projects yet. Create your first reel above.
            </div>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
              {projects.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between px-5 py-4 transition hover:bg-accent/40"
                >
                  <Link
                    to="/editor/$id"
                    params={{ id: p.id }}
                    className="flex-1 min-w-0"
                  >
                    <div className="truncate font-medium">{p.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {p.platform} · {p.width}×{p.height} · {p.fps}fps · updated{" "}
                      {new Date(p.updatedAt).toLocaleString()}
                    </div>
                  </Link>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={async () => {
                      if (confirm(`Delete "${p.name}"?`)) {
                        await deleteProject(p.id);
                        refresh();
                      }
                    }}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
