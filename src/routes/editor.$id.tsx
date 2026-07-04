import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  FilmIcon,
  Music2Icon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  UploadIcon,
  CopyIcon,
  GripVerticalIcon,
  DownloadIcon,
  SparklesIcon,
  ScissorsIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import ffmpegCoreUrl from "@ffmpeg/core?url";
import ffmpegWasmUrl from "@ffmpeg/core/wasm?url";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  fmtSize,
  fmtTime,
  getBlob,
  getProject,
  putBlob,
  saveProject,
  uid,
  type Clip,
  type Project,
  type VideoAsset,
} from "@/lib/db";

export const Route = createFileRoute("/editor/$id")({
  head: () => ({ meta: [{ title: "Editor — Reel Builder AI" }] }),
  component: Editor,
});

type UrlMap = Record<string, string>;
type FFmpegInstance = InstanceType<typeof import("@ffmpeg/ffmpeg").FFmpeg>;

let exportFfmpegPromise: Promise<FFmpegInstance> | null = null;

async function getExportFfmpeg(
  onMessage: (message: string) => void,
): Promise<FFmpegInstance> {
  if (exportFfmpegPromise) return exportFfmpegPromise;

  exportFfmpegPromise = (async () => {
    const { FFmpeg } = await import("@ffmpeg/ffmpeg");
    const { toBlobURL } = await import("@ffmpeg/util");
    let lastErr: unknown = null;
    const remoteCores = [
      "https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd",
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd",
    ];
    const candidates = [
      { label: "bundled", load: async () => ({ coreURL: ffmpegCoreUrl, wasmURL: ffmpegWasmUrl }) },
      ...remoteCores.map((CORE) => ({
        label: CORE,
        load: async () => ({
          coreURL: await toBlobURL(`${CORE}/ffmpeg-core.js`, "text/javascript"),
          wasmURL: await toBlobURL(`${CORE}/ffmpeg-core.wasm`, "application/wasm"),
        }),
      })),
    ];

    for (const candidate of candidates) {
      const ffmpeg = new FFmpeg();
      try {
        const core = await candidate.load();
        ffmpeg.on("log", ({ message }) => console.log("[ffmpeg]", message));
        await ffmpeg.load(core);
        return ffmpeg;
      } catch (err) {
        lastErr = err;
        console.warn("FFmpeg load failed from", candidate.label, err);
        ffmpeg.terminate();
      }
    }

    throw new Error(`Failed to load video exporter: ${lastErr instanceof Error ? lastErr.message : "network error"}`);
  })();

  try {
    return await exportFfmpegPromise;
  } catch (err) {
    exportFfmpegPromise = null;
    onMessage(err instanceof Error ? err.message : "Failed to load video exporter");
    throw err;
  }
}

async function deleteFfmpegFiles(ffmpeg: FFmpegInstance, names: Iterable<string>) {
  await Promise.all(
    Array.from(names, (name) => ffmpeg.deleteFile(name).catch(() => undefined)),
  );
}

function useProject(id: string) {
  const [project, setProject] = useState<Project | null>(null);
  const [urls, setUrls] = useState<UrlMap>({});
  const urlsRef = useRef<UrlMap>({});

  useEffect(() => {
    urlsRef.current = urls;
  }, [urls]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const p = await getProject(id);
      if (!p || cancelled) return;
      setProject(p);
      const entries = await Promise.all(
        [...p.videos.map((v) => v.id), ...(p.music ? [p.music.id] : [])].map(
          async (aid) => {
            const b = await getBlob(p.id, aid);
            return [aid, b ? URL.createObjectURL(b) : ""] as const;
          },
        ),
      );
      if (cancelled) {
        for (const [, url] of entries) {
          if (url) URL.revokeObjectURL(url);
        }
        return;
      }
      setUrls(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
      for (const url of Object.values(urlsRef.current)) {
        if (url) URL.revokeObjectURL(url);
      }
      urlsRef.current = {};
    };
  }, [id]);

  const update = useCallback((patch: Partial<Project> | ((p: Project) => Project)) => {
    setProject((cur) => {
      if (!cur) return cur;
      const next = typeof patch === "function" ? patch(cur) : { ...cur, ...patch };
      return next;
    });
  }, []);

  const addBlob = useCallback(
    async (assetId: string, blob: Blob) => {
      await putBlob(id, assetId, blob);
      setUrls((u) => {
        if (u[assetId]) URL.revokeObjectURL(u[assetId]);
        return { ...u, [assetId]: URL.createObjectURL(blob) };
      });
    },
    [id],
  );

  const removeUrl = useCallback((assetId: string) => {
    setUrls((u) => {
      if (!u[assetId]) return u;
      URL.revokeObjectURL(u[assetId]);
      const { [assetId]: _removed, ...rest } = u;
      return rest;
    });
  }, []);

  return { project, setProject, update, urls, addBlob, removeUrl };
}

async function probeVideo(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      const r = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
      URL.revokeObjectURL(url);
      resolve(r);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read video metadata"));
    };
    v.src = url;
  });
}

async function probeAudio(file: File): Promise<{ duration: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement("audio");
    a.preload = "metadata";
    a.onloadedmetadata = () => {
      const r = { duration: a.duration };
      URL.revokeObjectURL(url);
      resolve(r);
    };
    a.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read audio metadata"));
    };
    a.src = url;
  });
}

function Editor() {
  const { id } = Route.useParams();
  const { project, update, urls, addBlob, removeUrl } = useProject(id);
  const nav = useNavigate();

  // Autosave
  useEffect(() => {
    if (!project) return;
    const t = setTimeout(() => {
      saveProject(project).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [project]);

  // Save shortcut
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (project) saveProject(project);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [project]);

  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  useEffect(() => {
    if (project && !activeVideoId && project.videos.length) {
      setActiveVideoId(project.videos[0].id);
    }
  }, [project, activeVideoId]);

  if (!project) {
    return (
      <div className="grid min-h-screen place-items-center bg-background text-muted-foreground">
        Loading project…
      </div>
    );
  }

  const activeVideo = project.videos.find((v) => v.id === activeVideoId) ?? null;

  async function onImportVideos(files: FileList | File[]) {
    const list = Array.from(files);
    const added: VideoAsset[] = [];
    for (const f of list) {
      try {
        const meta = await probeVideo(f);
        const v: VideoAsset = {
          id: uid(),
          name: f.name,
          size: f.size,
          type: f.type || "video/mp4",
          duration: meta.duration,
          width: meta.width,
          height: meta.height,
        };
        await addBlob(v.id, f);
        added.push(v);
      } catch (e) {
        console.error(e);
      }
    }
    if (added.length) {
      update((p) => ({ ...p, videos: [...p.videos, ...added] }));
      if (!activeVideoId) setActiveVideoId(added[0].id);
    }
  }

  async function onImportMusic(file: File) {
    try {
      const { duration: _d } = await probeAudio(file);
      const musicId = uid();
      await addBlob(musicId, file);
      update((p) => ({
        ...p,
        music: {
          id: musicId,
          name: file.name,
          volume: 0.5,
          fadeIn: 0,
          fadeOut: 0,
          start: 0,
          loop: false,
        },
      }));
    } catch (e) {
      console.error(e);
    }
  }

  function addClip(clip: Omit<Clip, "id" | "name"> & Partial<Pick<Clip, "id" | "name">>) {
    const c: Clip = {
      id: clip.id ?? uid(),
      name: clip.name ?? `Clip ${project!.clips.length + 1}`,
      videoId: clip.videoId,
      start: clip.start,
      end: clip.end,
      keepAudio: clip.keepAudio ?? true,
      volume: clip.volume ?? 1,
      fadeIn: clip.fadeIn ?? 0,
      fadeOut: clip.fadeOut ?? 0,
    };
    update((p) => ({ ...p, clips: [...p.clips, c], order: [...p.order, c.id] }));
  }

  function updateClip(clipId: string, patch: Partial<Clip>) {
    update((p) => ({
      ...p,
      clips: p.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    }));
  }

  function deleteClip(clipId: string) {
    update((p) => ({
      ...p,
      clips: p.clips.filter((c) => c.id !== clipId),
      order: p.order.filter((i) => i !== clipId),
    }));
  }

  function duplicateClip(clipId: string) {
    const c = project!.clips.find((x) => x.id === clipId);
    if (!c) return;
    const nc = { ...c, id: uid(), name: `${c.name} copy` };
    update((p) => ({ ...p, clips: [...p.clips, nc], order: [...p.order, nc.id] }));
  }

  function reorder(oldIdx: number, newIdx: number) {
    update((p) => ({ ...p, order: arrayMove(p.order, oldIdx, newIdx) }));
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <TopBar
        name={project.name}
        onRename={(n) => update({ name: n })}
        onBack={() => nav({ to: "/" })}
        onSave={() => saveProject(project)}
        platform={project.platform}
      />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[minmax(280px,320px)_1fr_minmax(300px,360px)]">
        {/* LEFT: video library */}
        <VideoPanel
          project={project}
          activeId={activeVideoId}
          onSelect={setActiveVideoId}
          onImport={onImportVideos}
          onDelete={(vid) => {
            update((p) => ({
              ...p,
              videos: p.videos.filter((v) => v.id !== vid),
              clips: p.clips.filter((c) => c.videoId !== vid),
              order: p.order.filter((cid) => {
                const c = p.clips.find((x) => x.id === cid);
                return c && c.videoId !== vid;
              }),
            }));
            removeUrl(vid);
            if (activeVideoId === vid) setActiveVideoId(null);
          }}
        />

        {/* CENTER: preview + clip marker */}
        <ClipMarker
          video={activeVideo}
          url={activeVideo ? urls[activeVideo.id] : undefined}
          onAddClip={(start, end) =>
            activeVideo &&
            addClip({
              videoId: activeVideo.id,
              start,
              end,
              keepAudio: true,
              volume: 1,
              fadeIn: 0,
              fadeOut: 0,
            })
          }
        />

        {/* RIGHT: reel assembly + music + export */}
        <ReelPanel
          project={project}
          urls={urls}
          onReorder={reorder}
          onDeleteClip={deleteClip}
          onDuplicateClip={duplicateClip}
          onUpdateClip={updateClip}
          onImportMusic={onImportMusic}
          onRemoveMusic={() => {
            if (project.music) removeUrl(project.music.id);
            update((p) => ({ ...p, music: undefined }));
          }}
          onUpdateMusic={(patch) =>
            update((p) => (p.music ? { ...p, music: { ...p.music, ...patch } } : p))
          }
        />
      </div>
    </div>
  );
}

/* ---------------- Top bar ---------------- */
function TopBar({
  name,
  onRename,
  onBack,
  onSave,
  platform,
}: {
  name: string;
  onRename: (v: string) => void;
  onBack: () => void;
  onSave: () => void;
  platform: string;
}) {
  return (
    <header className="flex items-center justify-between border-b border-border bg-card/40 px-4 py-2.5">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={onBack}>
          <ArrowLeftIcon className="h-4 w-4" />
        </Button>
        <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary/15 text-primary">
          <FilmIcon className="h-4 w-4" />
        </div>
        <Input
          className="h-8 w-64 border-transparent bg-transparent text-sm font-medium focus-visible:border-border"
          value={name}
          onChange={(e) => onRename(e.target.value)}
        />
        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs capitalize text-muted-foreground">
          {platform}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onSave}>
          <SaveIcon className="mr-1.5 h-3.5 w-3.5" /> Save
        </Button>
      </div>
    </header>
  );
}

/* ---------------- Video library ---------------- */
function VideoPanel({
  project,
  activeId,
  onSelect,
  onImport,
  onDelete,
}: {
  project: Project;
  activeId: string | null;
  onSelect: (id: string) => void;
  onImport: (files: FileList | File[]) => void;
  onDelete: (id: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);

  return (
    <aside
      className={`flex min-h-0 flex-col rounded-2xl border ${drag ? "border-primary" : "border-border"} bg-card`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) onImport(e.dataTransfer.files);
      }}
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h3 className="text-sm font-medium">Source Videos</h3>
        <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
          <UploadIcon className="mr-1.5 h-3.5 w-3.5" /> Import
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*,.mkv,.webm"
          multiple
          hidden
          onChange={(e) => e.target.files && onImport(e.target.files)}
        />
      </div>
      <div className="flex-1 overflow-y-auto p-3">
        {project.videos.length === 0 ? (
          <div className="grid h-full place-items-center rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
            Drop videos here
            <br />
            or click Import
          </div>
        ) : (
          <ul className="space-y-2">
            {project.videos.map((v) => (
              <li
                key={v.id}
                onClick={() => onSelect(v.id)}
                className={`group cursor-pointer rounded-xl border p-3 transition ${
                  activeId === v.id
                    ? "border-primary bg-primary/5"
                    : "border-border bg-background hover:border-accent"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{v.name}</div>
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      {fmtTime(v.duration)} · {v.width}×{v.height} ·{" "}
                      {v.width > v.height ? "landscape" : v.width < v.height ? "portrait" : "square"}{" "}
                      · {fmtSize(v.size)}
                    </div>
                  </div>
                  <button
                    className="opacity-0 transition group-hover:opacity-100"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(`Remove "${v.name}"? Its clips will be removed too.`))
                        onDelete(v.id);
                    }}
                  >
                    <Trash2Icon className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

/* ---------------- Clip marker (center) ---------------- */
function ClipMarker({
  video,
  url,
  onAddClip,
}: {
  video: VideoAsset | null;
  url: string | undefined;
  onAddClip: (start: number, end: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [rate, setRate] = useState(1);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);

  useEffect(() => {
    setStart(0);
    setEnd(video?.duration ?? 0);
    setCurrent(0);
  }, [video?.id, video?.duration]);

  useEffect(() => {
    if (!video) return;
    const handler = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
      const v = videoRef.current;
      if (!v) return;
      if (e.key === " ") {
        e.preventDefault();
        v.paused ? v.play() : v.pause();
      } else if (e.key === "s" || e.key === "S") {
        setStart(v.currentTime);
      } else if (e.key === "e" || e.key === "E") {
        setEnd(v.currentTime);
      } else if (e.key === "a" || e.key === "A") {
        const s = Math.min(start, end);
        const en = Math.max(start, end);
        if (en - s > 0.05) onAddClip(s, en);
      } else if (e.key === "ArrowLeft") {
        v.currentTime = Math.max(0, v.currentTime - 0.033);
      } else if (e.key === "ArrowRight") {
        v.currentTime = Math.min(video.duration, v.currentTime + 0.033);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [video, start, end, onAddClip]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = rate;
  }, [rate, url]);

  return (
    <section className="flex min-h-0 flex-col rounded-2xl border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h3 className="text-sm font-medium">
          {video ? video.name : "Preview"}
        </h3>
        <span className="text-xs text-muted-foreground">
          Space play · S start · E end · A add
        </span>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="relative mx-auto flex w-full max-w-[420px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-black">
          {video && url ? (
            <video
              ref={videoRef}
              src={url}
              className="max-h-[60vh] w-full object-contain"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = rate;
              }}
              controls={false}
            />
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">
              Import a video to start marking clips.
            </div>
          )}
        </div>

        {video && (
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-3">
              <Button
                size="icon"
                variant="secondary"
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  v.paused ? v.play() : v.pause();
                }}
              >
                {playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
              </Button>
              <div className="min-w-[110px] font-mono text-xs tabular-nums text-muted-foreground">
                {fmtTime(current)} / {fmtTime(video.duration)}
              </div>
              <Slider
                value={[current]}
                min={0}
                max={video.duration}
                step={0.01}
                onValueChange={([v]) => {
                  const el = videoRef.current;
                  if (el) el.currentTime = v;
                }}
                className="flex-1"
              />
              <select
                value={rate}
                onChange={(e) => setRate(parseFloat(e.target.value))}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs"
              >
                {[0.25, 0.5, 1, 1.5, 2].map((r) => (
                  <option key={r} value={r}>
                    {r}x
                  </option>
                ))}
              </select>
            </div>

            {/* Trim range */}
            <div className="rounded-xl border border-border bg-background p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                <span>Clip range</span>
                <span className="font-mono tabular-nums">
                  {fmtTime(start)} → {fmtTime(end)}  ({fmtTime(Math.max(0, end - start))})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setStart(videoRef.current?.currentTime ?? 0)}
                >
                  Set Start
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setEnd(videoRef.current?.currentTime ?? video.duration)}
                >
                  Set End
                </Button>
                <div className="flex-1" />
                <Button
                  size="sm"
                  onClick={() => {
                    const s = Math.min(start, end);
                    const en = Math.max(start, end);
                    if (en - s > 0.05) onAddClip(s, en);
                  }}
                >
                  <PlusIcon className="mr-1 h-3.5 w-3.5" /> Add Clip
                </Button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <TimeInput label="Start" value={start} onChange={setStart} max={video.duration} />
                <TimeInput label="End" value={end} onChange={setEnd} max={video.duration} />
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function TimeInput({
  label,
  value,
  onChange,
  max,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  max: number;
}) {
  return (
    <label className="flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input
        type="number"
        min={0}
        max={max}
        step={0.01}
        value={Number(value.toFixed(2))}
        onChange={(e) => onChange(Math.max(0, Math.min(max, parseFloat(e.target.value) || 0)))}
        className="w-full bg-transparent font-mono tabular-nums outline-none"
      />
    </label>
  );
}

/* ---------------- Reel assembly + music + export ---------------- */
function ReelPanel({
  project,
  urls,
  onReorder,
  onDeleteClip,
  onDuplicateClip,
  onUpdateClip,
  onImportMusic,
  onRemoveMusic,
  onUpdateMusic,
}: {
  project: Project;
  urls: UrlMap;
  onReorder: (oldIdx: number, newIdx: number) => void;
  onDeleteClip: (id: string) => void;
  onDuplicateClip: (id: string) => void;
  onUpdateClip: (id: string, patch: Partial<Clip>) => void;
  onImportMusic: (f: File) => void;
  onRemoveMusic: () => void;
  onUpdateMusic: (patch: Partial<NonNullable<Project["music"]>>) => void;
}) {
  const [tab, setTab] = useState<"reel" | "audio" | "ai" | "export">("reel");
  const [masterMute, setMasterMute] = useState(false);
  const [masterVol, setMasterVol] = useState(1);
  const [showPreview, setShowPreview] = useState(false);
  const orderedClips = useMemo(
    () =>
      project.order
        .map((id) => project.clips.find((c) => c.id === id))
        .filter(Boolean) as Clip[],
    [project.order, project.clips],
  );
  const totalDuration = orderedClips.reduce((s, c) => s + (c.end - c.start), 0);

  return (
    <aside className="flex min-h-0 flex-col rounded-2xl border border-border bg-card">
      <nav className="flex items-center gap-1 border-b border-border p-1.5">
        {(
          [
            ["reel", "My Reel", FilmIcon],
            ["audio", "Audio", Music2Icon],
            ["ai", "AI Helpers", SparklesIcon],
            ["export", "Export", DownloadIcon],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
              tab === id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </nav>

      <div className="flex-1 overflow-y-auto p-3">
        {tab === "reel" && (
          <div className="space-y-3">
            {orderedClips.length > 0 && (
              <>
                <Button
                  className="w-full"
                  onClick={() => setShowPreview(true)}
                  disabled={orderedClips.length === 0}
                >
                  <PlayIcon className="mr-2 h-4 w-4" />
                  Preview Reel ({fmtTime(totalDuration)})
                </Button>
                <div className="rounded-xl border border-border bg-background p-3 space-y-3">
                  <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
                    Master Audio
                  </div>
                  <label className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2">
                      {masterMute ? <VolumeXIcon className="h-3.5 w-3.5" /> : <Volume2Icon className="h-3.5 w-3.5" />}
                      Mute all original audio
                    </span>
                    <input
                      type="checkbox"
                      checked={masterMute}
                      onChange={(e) => setMasterMute(e.target.checked)}
                    />
                  </label>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>Original audio volume</span>
                      <span>{Math.round(masterVol * 100)}%</span>
                    </div>
                    <Slider
                      value={[masterVol * 100]}
                      min={0}
                      max={100}
                      onValueChange={([v]) => setMasterVol(v / 100)}
                    />
                  </div>
                </div>
              </>
            )}
            <ReelList
              clips={orderedClips}
              videos={project.videos}
              urls={urls}
              onReorder={onReorder}
              onDelete={onDeleteClip}
              onDuplicate={onDuplicateClip}
              onUpdate={onUpdateClip}
              totalDuration={totalDuration}
            />
            {showPreview && (
              <PreviewDialog
                clips={orderedClips}
                urls={urls}
                music={project.music}
                masterMute={masterMute}
                masterVol={masterVol}
                onMasterMuteChange={setMasterMute}
                onMasterVolChange={setMasterVol}
                onUpdateClip={onUpdateClip}
                onImportMusic={onImportMusic}
                onRemoveMusic={onRemoveMusic}
                onUpdateMusic={onUpdateMusic}
                onClose={() => setShowPreview(false)}
              />
            )}
          </div>
        )}
        {tab === "audio" && (
          <AudioPanel
            project={project}
            url={project.music ? urls[project.music.id] : undefined}
            onImport={onImportMusic}
            onRemove={onRemoveMusic}
            onUpdate={onUpdateMusic}
          />
        )}
        {tab === "ai" && <AIHelpers />}
        {tab === "export" && (
          <ExportPanel
            project={project}
            urls={urls}
            clips={orderedClips}
            totalDuration={totalDuration}
            masterMute={masterMute}
            masterVol={masterVol}
          />
        )}
      </div>
    </aside>
  );
}

function ReelList({
  clips,
  videos,
  urls,
  onReorder,
  onDelete,
  onDuplicate,
  onUpdate,
  totalDuration,
}: {
  clips: Clip[];
  videos: VideoAsset[];
  urls: UrlMap;
  onReorder: (o: number, n: number) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Clip>) => void;
  totalDuration: number;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [expandedId, setExpandedId] = useState<string | null>(null);

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = clips.findIndex((c) => c.id === active.id);
    const newIdx = clips.findIndex((c) => c.id === over.id);
    if (oldIdx !== -1 && newIdx !== -1) onReorder(oldIdx, newIdx);
  }

  if (clips.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
        No clips yet.
        <br />
        Mark start/end and press <kbd className="mx-1 rounded bg-secondary px-1">A</kbd> to add.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
        <span>{clips.length} clips</span>
        <span className="font-mono tabular-nums">{fmtTime(totalDuration)} total</span>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={clips.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          <ul className="space-y-2">
            {clips.map((c, i) => (
              <SortableClipCard
                key={c.id}
                clip={c}
                index={i}
                video={videos.find((v) => v.id === c.videoId)}
                url={urls[c.videoId]}
                expanded={expandedId === c.id}
                onExpand={() => setExpandedId(expandedId === c.id ? null : c.id)}
                onDelete={() => onDelete(c.id)}
                onDuplicate={() => onDuplicate(c.id)}
                onUpdate={(p) => onUpdate(c.id, p)}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}

function SortableClipCard({
  clip,
  index,
  video,
  url,
  expanded,
  onExpand,
  onDelete,
  onDuplicate,
  onUpdate,
}: {
  clip: Clip;
  index: number;
  video?: VideoAsset;
  url?: string;
  expanded: boolean;
  onExpand: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onUpdate: (p: Partial<Clip>) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: clip.id,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };
  const dur = Math.max(0, clip.end - clip.start);

  return (
    <li
      ref={setNodeRef}
      style={style}
      className="rounded-xl border border-border bg-background"
    >
      <div className="flex items-center gap-2 p-2.5">
        <button
          {...attributes}
          {...listeners}
          className="cursor-grab p-1 text-muted-foreground hover:text-foreground"
        >
          <GripVerticalIcon className="h-4 w-4" />
        </button>
        <span className="grid h-6 w-6 place-items-center rounded-md bg-secondary text-[10px] font-medium">
          {index + 1}
        </span>
        <button className="flex-1 min-w-0 text-left" onClick={onExpand}>
          <div className="truncate text-sm font-medium">{clip.name}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {video?.name ?? "missing"} · {fmtTime(clip.start)}–{fmtTime(clip.end)} ({fmtTime(dur)})
          </div>
        </button>
        <button
          className="p-1 text-muted-foreground hover:text-foreground"
          onClick={() => onUpdate({ keepAudio: !clip.keepAudio })}
          title={clip.keepAudio ? "Mute" : "Unmute"}
        >
          {clip.keepAudio ? <Volume2Icon className="h-3.5 w-3.5" /> : <VolumeXIcon className="h-3.5 w-3.5" />}
        </button>
        <button className="p-1 text-muted-foreground hover:text-foreground" onClick={onDuplicate}>
          <CopyIcon className="h-3.5 w-3.5" />
        </button>
        <button className="p-1 text-muted-foreground hover:text-destructive" onClick={onDelete}>
          <Trash2Icon className="h-3.5 w-3.5" />
        </button>
      </div>
      {expanded && (
        <div className="space-y-3 border-t border-border p-3">
          <Input
            value={clip.name}
            onChange={(e) => onUpdate({ name: e.target.value })}
            className="h-8 text-sm"
          />
          {video && (
            <div className="grid grid-cols-2 gap-2">
              <TimeInput
                label="Start"
                value={clip.start}
                max={video.duration}
                onChange={(v) => onUpdate({ start: Math.min(v, clip.end - 0.05) })}
              />
              <TimeInput
                label="End"
                value={clip.end}
                max={video.duration}
                onChange={(v) => onUpdate({ end: Math.max(v, clip.start + 0.05) })}
              />
            </div>
          )}
          {url && (
            <video
              src={`${url}#t=${clip.start},${clip.end}`}
              controls
              className="w-full rounded-md bg-black"
            />
          )}
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Volume</span>
              <span>{Math.round(clip.volume * 100)}%</span>
            </div>
            <Slider
              value={[clip.volume * 100]}
              min={0}
              max={100}
              onValueChange={([v]) => onUpdate({ volume: v / 100 })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-muted-foreground">
              Fade in (s)
              <Input
                type="number"
                step={0.05}
                min={0}
                value={clip.fadeIn}
                onChange={(e) => onUpdate({ fadeIn: Math.max(0, parseFloat(e.target.value) || 0) })}
                className="mt-1 h-8"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              Fade out (s)
              <Input
                type="number"
                step={0.05}
                min={0}
                value={clip.fadeOut}
                onChange={(e) => onUpdate({ fadeOut: Math.max(0, parseFloat(e.target.value) || 0) })}
                className="mt-1 h-8"
              />
            </label>
          </div>
        </div>
      )}
    </li>
  );
}

function AudioPanel({
  project,
  url,
  onImport,
  onRemove,
  onUpdate,
}: {
  project: Project;
  url?: string;
  onImport: (f: File) => void;
  onRemove: () => void;
  onUpdate: (p: Partial<NonNullable<Project["music"]>>) => void;
}) {
  const inp = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-4">
      <input
        ref={inp}
        type="file"
        accept="audio/*,.mp3,.wav,.aac,.m4a"
        hidden
        onChange={(e) => e.target.files?.[0] && onImport(e.target.files[0])}
      />
      {!project.music ? (
        <button
          onClick={() => inp.current?.click()}
          className="grid w-full place-items-center rounded-xl border border-dashed border-border p-8 text-sm text-muted-foreground hover:border-primary hover:text-foreground"
        >
          <Music2Icon className="mb-2 h-5 w-5" />
          Add background music
        </button>
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-background p-3">
          <div className="flex items-center gap-2">
            <Music2Icon className="h-4 w-4 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{project.music.name}</div>
            </div>
            <button onClick={() => inp.current?.click()} className="text-xs text-muted-foreground hover:text-foreground">
              Replace
            </button>
            <button onClick={onRemove} className="p-1 text-muted-foreground hover:text-destructive">
              <Trash2Icon className="h-3.5 w-3.5" />
            </button>
          </div>
          {url && <audio src={url} controls className="w-full" />}
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Music volume</span>
              <span>{Math.round(project.music.volume * 100)}%</span>
            </div>
            <Slider
              value={[project.music.volume * 100]}
              min={0}
              max={100}
              onValueChange={([v]) => onUpdate({ volume: v / 100 })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-muted-foreground">
              Fade in (s)
              <Input
                type="number"
                step={0.1}
                min={0}
                value={project.music.fadeIn}
                onChange={(e) => onUpdate({ fadeIn: Math.max(0, parseFloat(e.target.value) || 0) })}
                className="mt-1 h-8"
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              Fade out (s)
              <Input
                type="number"
                step={0.1}
                min={0}
                value={project.music.fadeOut}
                onChange={(e) => onUpdate({ fadeOut: Math.max(0, parseFloat(e.target.value) || 0) })}
                className="mt-1 h-8"
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={project.music.loop}
              onChange={(e) => onUpdate({ loop: e.target.checked })}
            />
            Loop music if reel is longer
          </label>
        </div>
      )}
    </div>
  );
}

function AIHelpers() {
  const items: [string, string][] = [
    ["Remove Silent Gaps", "Trim long silent pauses from selected clips."],
    ["Normalize Audio", "Equalize volume across all clips."],
    ["Smooth Audio", "Reduce sudden changes between clips."],
    ["Sync Cuts to Music", "Nudge cut points to match music beats."],
    ["Suggest Transitions", "Recommend cut / fade / cross-dissolve."],
  ];
  return (
    <div className="space-y-2">
      <p className="px-1 pb-1 text-[11px] text-muted-foreground">
        Optional one-click enhancements. Coming soon — these live in the desktop build.
      </p>
      {items.map(([t, d]) => (
        <button
          key={t}
          disabled
          className="flex w-full items-start gap-3 rounded-xl border border-border bg-background p-3 text-left opacity-60"
        >
          <SparklesIcon className="mt-0.5 h-4 w-4 text-primary" />
          <div>
            <div className="text-sm font-medium">{t}</div>
            <div className="text-[11px] text-muted-foreground">{d}</div>
          </div>
        </button>
      ))}
    </div>
  );
}

/* ---------------- Export panel ---------------- */
function ExportPanel({
  project,
  urls,
  clips,
  totalDuration,
  masterMute,
  masterVol,
}: {
  project: Project;
  urls: UrlMap;
  clips: Clip[];
  totalDuration: number;
  masterMute: boolean;
  masterVol: number;
}) {
  const [status, setStatus] = useState<"idle" | "loading" | "rendering" | "done" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<string>("");
  const [outUrl, setOutUrl] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (outUrl) URL.revokeObjectURL(outUrl);
    };
  }, [outUrl]);

  function downloadExport() {
    if (!outUrl) return;
    const a = document.createElement("a");
    a.href = outUrl;
    a.download = `${project.name.replace(/[^a-z0-9-_ ]/gi, "").trim() || "reel"}.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function doExport() {
    if (clips.length === 0) return;
    const createdFiles = new Set<string>();
    let ffmpegForCleanup: FFmpegInstance | null = null;
    let progressHandler: ((p: { progress: number }) => void) | null = null;
    const startedAt = performance.now();
    let lastMark = startedAt;
    const mark = (label: string) => {
      const now = performance.now();
      console.info(
        `[export] ${label}: ${((now - lastMark) / 1000).toFixed(2)}s, total ${((now - startedAt) / 1000).toFixed(2)}s`,
      );
      lastMark = now;
    };
    try {
      if (outUrl) {
        URL.revokeObjectURL(outUrl);
        setOutUrl(null);
      }
      setStatus("loading");
      setProgress(0);
      setMessage("Loading FFmpeg (first run downloads ~30MB)…");
      const { fetchFile } = await import("@ffmpeg/util");
      const ffmpeg = await getExportFfmpeg(setMessage);
      ffmpegForCleanup = ffmpeg;
      mark("FFmpeg ready");

      progressHandler = (p) => setProgress(Math.min(100, Math.round(p.progress * 100)));
      ffmpeg.on("progress", progressHandler);

      setStatus("rendering");
      setMessage("Preparing source files…");
      // Write each unique video once
      const uniqueVids = Array.from(new Set(clips.map((c) => c.videoId)));
      const vidFile = new Map<string, string>();
      const hasAudio = new Map<string, boolean>();
      for (const vid of uniqueVids) {
        if (!urls[vid]) throw new Error("A clip source is missing. Re-import the video and try again.");
        const blob = await getBlob(project.id, vid);
        if (!blob) throw new Error("A clip source is missing. Re-import the video and try again.");
        const name = `src_${vid}.mp4`;
        await ffmpeg.writeFile(name, await fetchFile(blob));
        createdFiles.add(name);
        vidFile.set(vid, name);
        const probeOut = `probe_${vid}.txt`;
        await ffmpeg.ffprobe([
          "-v",
          "error",
          "-select_streams",
          "a:0",
          "-show_entries",
          "stream=codec_type",
          "-of",
          "csv=p=0",
          name,
          "-o",
          probeOut,
        ]).catch(() => undefined);
        createdFiles.add(probeOut);
        try {
          const probeData = (await ffmpeg.readFile(probeOut)) as Uint8Array;
          hasAudio.set(vid, new TextDecoder().decode(probeData).trim().length > 0);
        } catch {
          hasAudio.set(vid, false);
        }
      }
      mark("Prepared source files");

      // Cut each clip
      const outNames: string[] = [];
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i];
        setMessage(`Cutting clip ${i + 1}/${clips.length}…`);
        const out = `c_${i}.mp4`;
        const dur = Math.max(0.05, c.end - c.start);
        const src = vidFile.get(c.videoId)!;
        const vf = `scale=${project.width}:${project.height}:force_original_aspect_ratio=decrease,pad=${project.width}:${project.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${project.fps}`;
        const effVol = masterMute ? 0 : c.volume * masterVol;
        const useOriginalAudio = c.keepAudio && !masterMute && effVol > 0 && hasAudio.get(c.videoId);
        const af = [`volume=${effVol}`];
        if (c.fadeIn > 0) af.push(`afade=t=in:st=0:d=${Math.min(c.fadeIn, dur)}`);
        if (c.fadeOut > 0) af.push(`afade=t=out:st=${Math.max(0, dur - c.fadeOut)}:d=${Math.min(c.fadeOut, dur)}`);
        const args = [
          "-ss",
          c.start.toString(),
          "-i",
          src,
          "-t",
          dur.toString(),
          "-map",
          "0:v:0",
          "-vf",
          vf,
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-pix_fmt",
          "yuv420p",
        ];
        if (useOriginalAudio) {
          args.push(
            "-map",
            "0:a:0",
            "-af",
            af.join(","),
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "44100",
            "-ac",
            "2",
          );
        } else {
          args.push("-an");
        }
        args.push("-y", out);
        await ffmpeg.exec(args);
        createdFiles.add(out);

        // Ensure every segment has a matching audio track for reliable concat.
        if (!useOriginalAudio) {
          const withAudio = `c_${i}_a.mp4`;
          await ffmpeg.exec([
            "-f",
            "lavfi",
            "-t",
            dur.toString(),
            "-i",
            `anullsrc=r=44100:cl=stereo`,
            "-i",
            out,
            "-map",
            "1:v:0",
            "-map",
            "0:a:0",
            "-shortest",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-y",
            withAudio,
          ]);
          createdFiles.add(withAudio);
          outNames.push(withAudio);
        } else {
          outNames.push(out);
        }
        mark(`Cut clip ${i + 1}/${clips.length}`);
      }

      setMessage("Joining clips…");
      const listTxt = outNames.map((n) => `file '${n}'`).join("\n");
      await ffmpeg.writeFile("list.txt", new TextEncoder().encode(listTxt));
      createdFiles.add("list.txt");
      const joined = "joined.mp4";
      await ffmpeg.exec([
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        "list.txt",
        "-c",
        "copy",
        "-y",
        joined,
      ]);
      createdFiles.add(joined);
      mark("Joined clips");

      let finalName = joined;
      if (project.music && urls[project.music.id] && project.music.volume > 0) {
        setMessage("Mixing music…");
        const musicBlob = await getBlob(project.id, project.music.id);
        if (!musicBlob) throw new Error("Music source is missing. Re-import the audio and try again.");
        const ext = project.music.name.split(".").pop()?.replace(/[^a-z0-9]/gi, "") || "dat";
        const musicName = `music.${ext}`;
        await ffmpeg.writeFile(musicName, await fetchFile(musicBlob));
        createdFiles.add(musicName);
        const musicVol = project.music.volume;
        finalName = "final.mp4";
        const musicFilters = [
          `atrim=start=${Math.max(0, project.music.start || 0)}`,
          "asetpts=PTS-STARTPTS",
          `volume=${musicVol}`,
        ];
        if (project.music.fadeIn > 0) musicFilters.push(`afade=t=in:st=0:d=${Math.min(project.music.fadeIn, totalDuration)}`);
        if (project.music.fadeOut > 0) musicFilters.push(`afade=t=out:st=${Math.max(0, totalDuration - project.music.fadeOut)}:d=${Math.min(project.music.fadeOut, totalDuration)}`);
        const mixArgs = [
          "-i",
          joined,
        ];
        if (project.music.loop) mixArgs.push("-stream_loop", "-1");
        mixArgs.push(
          "-i",
          musicName,
          "-filter_complex",
          `[1:a]${musicFilters.join(",")}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0[a]`,
          "-map",
          "0:v:0",
          "-map",
          "[a]",
          "-c:v",
          "copy",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-shortest",
          "-y",
          finalName,
        );
        await ffmpeg.exec(mixArgs);
        createdFiles.add(finalName);
        mark("Mixed music");
      }

      setMessage("Finalizing…");
      const data = (await ffmpeg.readFile(finalName)) as Uint8Array;
      // Copy into a fresh ArrayBuffer so Blob accepts a plain ArrayBuffer, not ArrayBufferLike.
      const ab = new ArrayBuffer(data.byteLength);
      new Uint8Array(ab).set(data);
      const blob = new Blob([ab], { type: "video/mp4" });
      setOutUrl(URL.createObjectURL(blob));
      setStatus("done");
      setMessage("");
      mark("Finalized output");
    } catch (e) {
      console.error(e);
      setStatus("error");
      setMessage(e instanceof Error ? e.message : "Export failed");
    } finally {
      if (ffmpegForCleanup) {
        if (progressHandler) ffmpegForCleanup.off("progress", progressHandler);
        await deleteFfmpegFiles(ffmpegForCleanup, createdFiles);
        mark("Cleaned FFmpeg workspace");
      }
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-background p-3 text-sm">
        <Row k="Clips" v={clips.length.toString()} />
        <Row k="Duration" v={fmtTime(totalDuration)} />
        <Row k="Output" v={`${project.width}×${project.height} @ ${project.fps}fps`} />
        <Row k="Format" v="MP4 · H.264 · AAC" />
      </div>

      {status === "idle" && (
        <Button className="w-full" disabled={clips.length === 0} onClick={doExport}>
          <DownloadIcon className="mr-2 h-4 w-4" /> Generate Reel
        </Button>
      )}
      {(status === "loading" || status === "rendering") && (
        <div className="space-y-2 rounded-xl border border-border bg-background p-3">
          <div className="flex items-center gap-2 text-sm">
            <ScissorsIcon className="h-3.5 w-3.5 animate-pulse text-primary" />
            <span>{message || "Rendering…"}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}
      {status === "done" && outUrl && (
        <div className="space-y-3 rounded-xl border border-border bg-background p-3">
          <video src={outUrl} controls className="w-full rounded-md bg-black" />
          <div className="flex gap-2">
            <Button className="flex-1" size="sm" onClick={downloadExport}>
              <DownloadIcon className="mr-1.5 h-3.5 w-3.5" /> Download
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setStatus("idle");
                setOutUrl(null);
                setProgress(0);
              }}
            >
              Export Again
            </Button>
          </div>
        </div>
      )}
      {status === "error" && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          {message}
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setStatus("idle")}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between py-0.5 text-xs">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-mono tabular-nums">{v}</span>
    </div>
  );
}

/* ---------------- Reel preview player ---------------- */
function PreviewDialog({
  clips,
  urls,
  music,
  masterMute,
  masterVol,
  onMasterMuteChange,
  onMasterVolChange,
  onUpdateClip,
  onImportMusic,
  onRemoveMusic,
  onUpdateMusic,
  onClose,
}: {
  clips: Clip[];
  urls: UrlMap;
  music: Project["music"];
  masterMute: boolean;
  masterVol: number;
  onMasterMuteChange: (v: boolean) => void;
  onMasterVolChange: (v: number) => void;
  onUpdateClip: (id: string, patch: Partial<Clip>) => void;
  onImportMusic: (f: File) => void;
  onRemoveMusic: () => void;
  onUpdateMusic: (patch: Partial<NonNullable<Project["music"]>>) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const musicRef = useRef<HTMLAudioElement>(null);
  const musicInputRef = useRef<HTMLInputElement>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [lastMusicVolume, setLastMusicVolume] = useState(music?.volume && music.volume > 0 ? music.volume : 0.5);
  const cumStarts = useMemo(() => {
    const arr: number[] = [];
    let acc = 0;
    for (const c of clips) {
      arr.push(acc);
      acc += Math.max(0, c.end - c.start);
    }
    return arr;
  }, [clips]);
  const total = cumStarts.length ? cumStarts[cumStarts.length - 1] + Math.max(0, clips[clips.length - 1].end - clips[clips.length - 1].start) : 0;

  const currentClip = clips[index];
  const currentUrl = currentClip ? urls[currentClip.videoId] : undefined;
  const currentMuted = masterMute || !currentClip?.keepAudio;
  const currentVolume = Math.max(0, Math.min(1, (currentClip?.volume ?? 1) * masterVol));

  useEffect(() => {
    if (music?.volume && music.volume > 0) setLastMusicVolume(music.volume);
  }, [music?.volume]);

  useEffect(() => {
    return () => {
      videoRef.current?.pause();
      musicRef.current?.pause();
    };
  }, []);

  // Load new clip on index change
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !currentClip) return;
    const onLoaded = () => {
      v.currentTime = currentClip.start;
      v.muted = currentMuted;
      v.volume = currentVolume;
      if (playing) v.play().catch(() => {});
    };
    v.addEventListener("loadedmetadata", onLoaded, { once: true });
    return () => v.removeEventListener("loadedmetadata", onLoaded);
  }, [index, currentClip, currentMuted, currentVolume, playing]);

  // Apply mute/volume live
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !currentClip) return;
    v.muted = currentMuted;
    v.volume = currentVolume;
  }, [currentClip, currentMuted, currentVolume]);

  // Music sync
  useEffect(() => {
    const m = musicRef.current;
    if (!m || !music) return;
    m.volume = music.volume;
    m.loop = music.loop;
    if (playing) m.play().catch(() => {});
    else m.pause();
  }, [music, playing]);

  function handleTimeUpdate() {
    const v = videoRef.current;
    if (!v || !currentClip) return;
    setElapsed(cumStarts[index] + Math.max(0, v.currentTime - currentClip.start));
    if (v.currentTime >= currentClip.end - 0.02) {
      if (index + 1 < clips.length) {
        setIndex(index + 1);
      } else {
        v.pause();
        setPlaying(false);
        const m = musicRef.current;
        if (m) m.pause();
      }
    }
  }

  function togglePlay() {
    const v = videoRef.current;
    const m = musicRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      m?.play().catch(() => {});
      setPlaying(true);
    } else {
      v.pause();
      m?.pause();
      setPlaying(false);
    }
  }

  function restart() {
    setIndex(0);
    setElapsed(0);
    setPlaying(true);
    const m = musicRef.current;
    if (m) {
      m.currentTime = 0;
      m.play().catch(() => {});
    }
  }

  function toggleMusicMute() {
    if (!music) return;
    if (music.volume > 0) {
      setLastMusicVolume(music.volume);
      onUpdateMusic({ volume: 0 });
    } else {
      onUpdateMusic({ volume: lastMusicVolume || 0.5 });
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reel Preview</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative mx-auto aspect-[9/16] w-full max-w-[300px] overflow-hidden rounded-xl bg-black">
            {currentUrl ? (
              <video
                ref={videoRef}
                key={`${currentClip?.id}-${currentClip?.start}-${currentClip?.end}`}
                src={currentUrl}
                autoPlay
                playsInline
                muted={currentMuted}
                onLoadedMetadata={(e) => {
                  if (!currentClip) return;
                  e.currentTarget.currentTime = currentClip.start;
                  e.currentTarget.muted = currentMuted;
                  e.currentTarget.volume = currentVolume;
                  if (playing) e.currentTarget.play().catch(() => {});
                }}
                onTimeUpdate={handleTimeUpdate}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="grid h-full place-items-center text-xs text-muted-foreground">
                No clips
              </div>
            )}
            {music && urls[music.id] && (
              <audio ref={musicRef} src={urls[music.id]} />
            )}
          </div>
          <input
            ref={musicInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.aac,.m4a"
            hidden
            onChange={(e) => e.target.files?.[0] && onImportMusic(e.target.files[0])}
          />
          <div className="flex items-center gap-2">
            <Button size="icon" variant="secondary" onClick={togglePlay}>
              {playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
            </Button>
            <Button size="sm" variant="ghost" onClick={restart}>
              Restart
            </Button>
            <div className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
              {fmtTime(elapsed)} / {fmtTime(total)}
            </div>
          </div>
          <div className="space-y-3 rounded-xl border border-border bg-background p-3">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="flex items-center gap-2">
                {currentMuted ? <VolumeXIcon className="h-3.5 w-3.5" /> : <Volume2Icon className="h-3.5 w-3.5" />}
                Current clip audio
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={!currentClip}
                onClick={() => currentClip && onUpdateClip(currentClip.id, { keepAudio: !currentClip.keepAudio })}
              >
                {currentClip?.keepAudio ? "Mute clip" : "Unmute clip"}
              </Button>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>All original audio</span>
                <span>{masterMute ? "Muted" : `${Math.round(masterVol * 100)}%`}</span>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => onMasterMuteChange(!masterMute)}>
                  {masterMute ? "Unmute all" : "Mute all"}
                </Button>
                <Slider
                  value={[masterVol * 100]}
                  min={0}
                  max={100}
                  onValueChange={([v]) => onMasterVolChange(v / 100)}
                />
              </div>
            </div>
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  <Music2Icon className="h-3.5 w-3.5" />
                  <span className="truncate">{music ? music.name : "No music added"}</span>
                </span>
                <div className="flex shrink-0 gap-1">
                  <Button size="sm" variant="secondary" onClick={() => musicInputRef.current?.click()}>
                    {music ? "Replace" : "Add"}
                  </Button>
                  {music && (
                    <Button size="sm" variant="ghost" onClick={toggleMusicMute}>
                      {music.volume > 0 ? "Mute" : "Unmute"}
                    </Button>
                  )}
                  {music && (
                    <Button size="sm" variant="ghost" onClick={onRemoveMusic}>
                      Remove
                    </Button>
                  )}
                </div>
              </div>
              {music && (
                <>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>Music volume</span>
                      <span>{Math.round(music.volume * 100)}%</span>
                    </div>
                    <Slider
                      value={[music.volume * 100]}
                      min={0}
                      max={100}
                      onValueChange={([v]) => onUpdateMusic({ volume: v / 100 })}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={music.loop}
                      onChange={(e) => onUpdateMusic({ loop: e.target.checked })}
                    />
                    Loop music
                  </label>
                </>
              )}
            </div>
          </div>
          <div className="text-[11px] text-muted-foreground">
            Clip {index + 1} of {clips.length}
            {currentClip && ` · ${currentClip.name}`}
            {currentMuted && " · current clip muted"}
            {music && music.volume > 0 && ` · music ${Math.round(music.volume * 100)}%`}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
