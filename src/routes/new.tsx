import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveProject, uid, type Project } from "@/lib/db";

export const Route = createFileRoute("/new")({
  head: () => ({ meta: [{ title: "New Reel — Reel Builder AI" }] }),
  component: NewProject,
});

const PLATFORMS = [
  { id: "instagram", label: "Instagram Reel" },
  { id: "youtube", label: "YouTube Shorts" },
  { id: "tiktok", label: "TikTok" },
] as const;

function NewProject() {
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<Project["platform"]>("instagram");

  async function create() {
    if (!name.trim()) return;
    const p: Project = {
      id: uid(),
      name: name.trim(),
      platform,
      width: 1080,
      height: 1920,
      fps: 30,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      videos: [],
      clips: [],
      order: [],
    };
    await saveProject(p);
    nav({ to: "/editor/$id", params: { id: p.id } });
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-lg px-6 py-12">
        <Link to="/" className="mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon className="h-4 w-4" /> Back
        </Link>
        <h1 className="mb-1 text-2xl font-semibold tracking-tight">Create New Reel</h1>
        <p className="mb-8 text-sm text-muted-foreground">Two clicks to a fresh project.</p>

        <div className="space-y-5 rounded-2xl border border-border bg-card p-6">
          <div className="space-y-2">
            <Label>Project Name</Label>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Beach trip Reel"
              onKeyDown={(e) => e.key === "Enter" && create()}
            />
          </div>
          <div className="space-y-2">
            <Label>Target Platform</Label>
            <div className="grid grid-cols-3 gap-2">
              {PLATFORMS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setPlatform(p.id)}
                  className={`rounded-lg border px-3 py-2 text-sm transition ${
                    platform === p.id
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background hover:bg-accent/40"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
            Output: 1080×1920, 30 fps, MP4/AAC. Change in Settings.
          </div>
          <Button className="w-full" onClick={create} disabled={!name.trim()}>
            Create Project
          </Button>
        </div>
      </div>
    </div>
  );
}