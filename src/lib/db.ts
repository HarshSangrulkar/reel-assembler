import { openDB, type IDBPDatabase } from "idb";

export type ProjectMeta = {
  id: string;
  name: string;
  platform: "instagram" | "youtube" | "tiktok";
  width: number;
  height: number;
  fps: number;
  createdAt: number;
  updatedAt: number;
};

export type VideoAsset = {
  id: string;
  name: string;
  size: number;
  type: string;
  duration: number;
  width: number;
  height: number;
};

export type MusicAsset = {
  id: string;
  name: string;
  size: number;
  type: string;
  duration: number;
};

export type Clip = {
  id: string;
  name: string;
  videoId: string;
  start: number;
  end: number;
  keepAudio: boolean;
  volume: number;
  fadeIn: number;
  fadeOut: number;
};

export type Project = ProjectMeta & {
  videos: VideoAsset[];
  clips: Clip[]; // library
  order: string[]; // clip ids in reel order
  music?: {
    id: string;
    name: string;
    volume: number;
    fadeIn: number;
    fadeOut: number;
    start: number;
    loop: boolean;
  };
};

let dbp: Promise<IDBPDatabase> | null = null;
function getDB() {
  if (!dbp) {
    dbp = openDB("reel-builder", 1, {
      upgrade(db) {
        db.createObjectStore("projects", { keyPath: "id" });
        db.createObjectStore("blobs"); // key: `${projectId}:${assetId}`
      },
    });
  }
  return dbp;
}

export async function listProjects(): Promise<ProjectMeta[]> {
  const db = await getDB();
  const all = (await db.getAll("projects")) as Project[];
  return all
    .map(({ videos: _v, clips: _c, order: _o, music: _m, ...meta }) => meta)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<Project | undefined> {
  const db = await getDB();
  return db.get("projects", id);
}

export async function saveProject(p: Project) {
  const db = await getDB();
  p.updatedAt = Date.now();
  await db.put("projects", p);
}

export async function deleteProject(id: string) {
  const db = await getDB();
  const tx = db.transaction(["projects", "blobs"], "readwrite");
  await tx.objectStore("projects").delete(id);
  const blobStore = tx.objectStore("blobs");
  const keys = (await blobStore.getAllKeys()) as string[];
  await Promise.all(
    keys.filter((k) => k.startsWith(`${id}:`)).map((k) => blobStore.delete(k)),
  );
  await tx.done;
}

export async function putBlob(projectId: string, assetId: string, blob: Blob) {
  const db = await getDB();
  await db.put("blobs", blob, `${projectId}:${assetId}`);
}

export async function getBlob(projectId: string, assetId: string): Promise<Blob | undefined> {
  const db = await getDB();
  return db.get("blobs", `${projectId}:${assetId}`);
}

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function fmtTime(s: number) {
  if (!isFinite(s)) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.floor((s % 1) * 100);
  return `${m}:${sec.toString().padStart(2, "0")}.${ms.toString().padStart(2, "0")}`;
}

export function fmtSize(bytes: number) {
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(1)} ${u[i]}`;
}