import type { Express, Request, Response } from "express";
import type { Server } from "http";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import multer from "multer";
import path from "path";
import fs from "fs";
import { v2 as cloudinary } from "cloudinary";
import bcrypt from "bcrypt";
import rateLimit from "express-rate-limit";
import { storage, pool } from "./storage";
import { insertUserSchema, insertScheduleSchema, insertExerciseSchema, insertCompletionSchema, clientSchedules } from "@shared/schema";
import { eq } from "drizzle-orm";
import { db } from "./storage";
import { z } from "zod";

const BCRYPT_ROUNDS = 10;

const PgStore = connectPgSimple(session);

// Cloudinary config (only if credentials are set)
const useCloudinary = !!(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);
if (useCloudinary) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

// Multer — use memory storage when Cloudinary is available, disk otherwise
const uploadDir = process.env.NODE_ENV === "production" ? "/tmp/uploads" : path.join(process.cwd(), "uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: useCloudinary
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: uploadDir,
        filename: (_req, file, cb) => {
          const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          cb(null, unique + path.extname(file.originalname));
        },
      }),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("video/")) cb(null, true);
    else cb(new Error("Only video files allowed"));
  },
});

// Upload video — returns { url, filename }
async function uploadVideo(file: Express.Multer.File): Promise<{ url: string; filename: string }> {
  if (useCloudinary) {
    // Upload buffer to Cloudinary
    const result = await new Promise<any>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { resource_type: "video", folder: "a7medfit", use_filename: true },
        (err, res) => (err ? reject(err) : resolve(res))
      );
      stream.end(file.buffer);
    });
    return { url: result.secure_url, filename: file.originalname };
  } else {
    // Local disk fallback
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const filename = unique + path.extname(file.originalname);
    fs.writeFileSync(path.join(uploadDir, filename), file.buffer);
    return { url: `/api/videos/${filename}`, filename: file.originalname };
  }
}

declare module "express-session" {
  interface SessionData {
    userId?: number;
  }
}

export function registerRoutes(httpServer: Server, app: Express) {
  // Trust Render's proxy
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=15552000");
    }
    next();
  });

  if (process.env.NODE_ENV === "production" && !useCloudinary) {
    console.warn("WARNING: Cloudinary is not configured. Uploaded videos are saved to /tmp and will be lost on every redeploy or restart.");
  }

  // HTTPS redirect
  app.use((req, res, next) => {
    if (req.headers["x-forwarded-proto"] === "http") {
      return res.redirect(301, `https://${req.headers.host}${req.url}`);
    }
    next();
  });

  // Rate limiting — max 10 attempts per 15 minutes on auth routes
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: "Too many attempts. Please try again in 15 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
  });

  // Session + Passport setup
  app.use(
    session({
      secret: process.env.SESSION_SECRET || crypto.randomUUID(),
      resave: false,
      saveUninitialized: false,
      store: new PgStore({
        conString: process.env.DATABASE_URL,
        tableName: "user_sessions",
        createTableIfMissing: true,
      }),
      // "auto" marks the cookie secure-only whenever the request came in over HTTPS
      cookie: { secure: "auto", httpOnly: true, sameSite: "lax", maxAge: 7 * 24 * 60 * 60 * 1000 },
    })
  );
  app.use(passport.initialize());
  app.use(passport.session());

  passport.use(
    new LocalStrategy({ usernameField: "email" }, async (email, password, done) => {
      try {
        const user = await storage.getUserByEmail(email);
        if (!user) return done(null, false, { message: "Invalid credentials" });
        const match = await bcrypt.compare(password, user.password);
        if (!match) return done(null, false, { message: "Invalid credentials" });
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    })
  );
  passport.serializeUser((user: any, done) => done(null, user.id));
  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await storage.getUserById(id);
      done(null, user || false);
    } catch (err) {
      done(err);
    }
  });

  // Auth middleware
  const requireAuth = (req: Request, res: Response, next: any) => {
    if (req.isAuthenticated()) return next();
    res.status(401).json({ error: "Unauthorized" });
  };
  const requireCoach = (req: Request, res: Response, next: any) => {
    if (req.isAuthenticated() && (req.user as any).role === "coach") return next();
    res.status(403).json({ error: "Coach access required" });
  };

  // Coaches can open any schedule; clients only the schedules assigned to them
  const canAccessSchedule = async (user: any, scheduleId: number) => {
    if (user.role === "coach") return true;
    const ids = await storage.getClientScheduleIds(user.id);
    return ids.includes(scheduleId);
  };

  // ─── SECRET COACH SETUP (one-time, protected by env secret) ────────────────
  app.post("/api/auth/setup-coach", authLimiter, async (req, res) => {
    try {
      const { name, email, password, secret } = req.body;
      // No default: coach setup only works when COACH_SECRET is set in the environment
      const coachSecret = process.env.COACH_SECRET;
      if (!coachSecret || typeof secret !== "string" || secret !== coachSecret) {
        return res.status(403).json({ error: "Invalid secret" });
      }
      if (typeof name !== "string" || !name.trim() || typeof email !== "string" || !email.trim() || typeof password !== "string" || password.length < 8) {
        return res.status(400).json({ error: "Name, email and a password of at least 8 characters are required" });
      }
      const existing = await storage.getUserByEmail(email);
      if (existing) return res.status(409).json({ error: "Email already registered" });
      const hashed = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const user = await storage.createUser({ name, email, password: hashed, role: "coach" });
      req.login(user, (err) => {
        if (err) return res.status(500).json({ error: "Login error" });
        const { password: _, ...safeUser } = user;
        res.json(safeUser);
      });
    } catch (err) {
      console.error("Setup coach error:", err);
      res.status(500).json({ error: "Failed to create coach" });
    }
  });

  // ─── KEEP-ALIVE (prevents Render free tier from sleeping) ──────────────────
  app.get("/api/ping", (_req, res) => res.json({ ok: true }));

  // Self-ping every 10 minutes to stay awake
  const appUrl = process.env.RENDER_EXTERNAL_URL || "";
  if (appUrl) {
    setInterval(async () => {
      try {
        await fetch(`${appUrl}/api/ping`);
      } catch (_) {}
    }, 10 * 60 * 1000); // every 10 minutes
  }

  // ─── AUTH ──────────────────────────────────────────────────────────────────
  app.post("/api/auth/register", authLimiter, async (req, res) => {
    try {
      const parsed = insertUserSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
      if (parsed.data.role === "coach") return res.status(403).json({ error: "Coach accounts must be created by the admin" });
      const existing = await storage.getUserByEmail(parsed.data.email);
      if (existing) return res.status(409).json({ error: "Email already registered" });
      const hashed = await bcrypt.hash(parsed.data.password, BCRYPT_ROUNDS);
      const user = await storage.createUser({ ...parsed.data, password: hashed });
      req.login(user, (err) => {
        if (err) return res.status(500).json({ error: "Login error" });
        const { password: _, ...safeUser } = user;
        res.json(safeUser);
      });
    } catch (err) {
      console.error("Register error:", err);
      res.status(500).json({ error: "Registration failed" });
    }
  });

  app.post("/api/auth/login", authLimiter, (req, res, next) => {
    passport.authenticate("local", (err: any, user: any, info: any) => {
      if (err) return next(err);
      if (!user) return res.status(401).json({ error: info?.message || "Invalid credentials" });
      req.login(user, (err) => {
        if (err) return next(err);
        const { password: _, ...safeUser } = user;
        res.json(safeUser);
      });
    })(req, res, next);
  });

  app.post("/api/auth/logout", (req, res) => {
    req.logout(() => res.json({ success: true }));
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    const { password: _, ...safeUser } = req.user as any;
    res.json(safeUser);
  });

  // ─── USERS ─────────────────────────────────────────────────────────────────
  app.get("/api/clients", requireCoach, async (_req, res) => {
    try {
      const clients = (await storage.getAllClients()).map(({ password: _, ...u }) => u);
      res.json(clients);
    } catch (err) {
      res.status(500).json({ error: "Failed to get clients" });
    }
  });

  app.patch("/api/clients/:id", requireCoach, async (req, res) => {
    try {
      const { name } = req.body;
      if (!name?.trim()) return res.status(400).json({ error: "Name is required" });
      const initials = name.trim().split(" ").map((n: string) => n[0]).join("").toUpperCase().slice(0, 2);
      const result = await storage.updateClientName(Number(req.params.id), name.trim(), initials);
      if (!result) return res.status(404).json({ error: "Client not found" });
      const { password: _, ...safe } = result;
      res.json(safe);
    } catch (err) {
      res.status(500).json({ error: "Failed to update client" });
    }
  });

  app.delete("/api/clients/:id", requireCoach, async (req, res) => {
    try {
      await storage.deleteClient(Number(req.params.id));
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete client" });
    }
  });

  // ─── SCHEDULES ─────────────────────────────────────────────────────────────
  app.get("/api/schedules", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      if (user.role === "coach") {
        res.json(await storage.getSchedulesByCoach(user.id));
      } else {
        res.json(await storage.getSchedulesForClient(user.id));
      }
    } catch (err) {
      res.status(500).json({ error: "Failed to get schedules" });
    }
  });

  // Returns the client's own assignment row (includes startDate)
  app.get("/api/my-assignment", requireAuth, async (req, res) => {
    try {
      const user = (req as any).user;
      const result = await db.select().from(clientSchedules).where(eq(clientSchedules.clientId, user.id));
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: "Failed to get assignment" });
    }
  });

  app.get("/api/schedules/:id", requireAuth, async (req, res) => {
    try {
      if (!(await canAccessSchedule(req.user, Number(req.params.id)))) return res.status(404).json({ error: "Not found" });
      const s = await storage.getScheduleById(Number(req.params.id));
      if (!s) return res.status(404).json({ error: "Not found" });
      res.json(s);
    } catch (err) {
      res.status(500).json({ error: "Failed to get schedule" });
    }
  });

  app.post("/api/schedules", requireCoach, async (req, res) => {
    try {
      const user = req.user as any;
      const parsed = insertScheduleSchema.safeParse({ ...req.body, coachId: user.id });
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
      res.json(await storage.createSchedule(parsed.data));
    } catch (err) {
      console.error("Create schedule error:", err);
      res.status(500).json({ error: "Failed to create schedule" });
    }
  });

  app.patch("/api/schedules/:id", requireCoach, async (req, res) => {
    try {
      const id = Number(req.params.id);
      // Build update object with only the fields that were sent
      const allowed = ["title", "description", "weekStart", "status"];
      const data: any = {};
      for (const key of allowed) {
        if (req.body[key] !== undefined) data[key] = req.body[key];
      }
      if (Object.keys(data).length === 0) return res.status(400).json({ error: "Nothing to update" });
      // Use raw SQL to avoid Drizzle type coercion issues
      const { pool } = await import("./storage");
      const keys = Object.keys(data);
      // Convert camelCase to snake_case for SQL
      const toSnake = (s: string) => s.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`);
      const setClause = keys.map((k, i) => `${toSnake(k)} = $${i + 1}`).join(", ");
      const values = [...keys.map((k) => data[k]), id];
      const result = await pool.query(
        `UPDATE schedules SET ${setClause} WHERE id = $${keys.length + 1} RETURNING *`,
        values
      );
      if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });
      res.json(result.rows[0]);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update schedule" });
    }
  });

  app.delete("/api/schedules/:id", requireCoach, async (req, res) => {
    try {
      await storage.deleteSchedule(Number(req.params.id));
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete schedule" });
    }
  });

  // ─── EXERCISES ─────────────────────────────────────────────────────────────
  app.get("/api/schedules/:id/exercises", requireAuth, async (req, res) => {
    try {
      if (!(await canAccessSchedule(req.user, Number(req.params.id)))) return res.status(404).json({ error: "Not found" });
      res.json(await storage.getExercisesBySchedule(Number(req.params.id)));
    } catch (err) {
      res.status(500).json({ error: "Failed to get exercises" });
    }
  });

  app.post("/api/schedules/:id/exercises", requireCoach, upload.single("video"), async (req, res) => {
    try {
      const body = { ...req.body, scheduleId: Number(req.params.id) };
      if (req.file) {
        const { url, filename } = await uploadVideo(req.file);
        body.videoUrl = url;
        body.videoFilename = filename;
      } else if (body.youtubeUrl) {
        body.videoUrl = body.youtubeUrl;
        body.videoFilename = "youtube";
        delete body.youtubeUrl;
      }
      if (body.sets) body.sets = parseInt(body.sets);
      if (body.reps) body.reps = parseInt(body.reps);
      if (body.durationSeconds) body.durationSeconds = parseInt(body.durationSeconds);
      if (body.dayOfWeek !== undefined) body.dayOfWeek = parseInt(body.dayOfWeek);
      if (body.orderIndex !== undefined) body.orderIndex = parseInt(body.orderIndex);

      // Auto-fill muscleGroup from library if not provided
      if (!body.muscleGroup && body.title) {
        const libExercises = await storage.getLibraryExercises();
        const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
        const match = libExercises.find((l) => normalize(l.title) === normalize(body.title));
        if (match?.muscleGroup) body.muscleGroup = match.muscleGroup;
      }

      const parsed = insertExerciseSchema.safeParse(body);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
      res.json(await storage.createExercise(parsed.data));
    } catch (err) {
      console.error("Create exercise error:", err);
      res.status(500).json({ error: "Failed to create exercise" });
    }
  });

  app.patch("/api/exercises/:id", requireCoach, upload.single("video"), async (req, res) => {
    try {
      const body = { ...req.body };
      if (req.file) {
        const { url, filename } = await uploadVideo(req.file);
        body.videoUrl = url;
        body.videoFilename = filename;
      }
      if (body.sets) body.sets = parseInt(body.sets);
      if (body.reps) body.reps = parseInt(body.reps);
      if (body.durationSeconds) body.durationSeconds = parseInt(body.durationSeconds);
      const updated = await storage.updateExercise(Number(req.params.id), body);
      if (!updated) return res.status(404).json({ error: "Not found" });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: "Failed to update exercise" });
    }
  });

  app.delete("/api/exercises/:id", requireCoach, async (req, res) => {
    try {
      await storage.deleteExercise(Number(req.params.id));
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete exercise" });
    }
  });

  // Video streaming (local fallback only)
  app.get("/api/videos/:filename", requireAuth, (req, res) => {
    // basename() stops "../" tricks from reading files outside the upload folder
    const filePath = path.join(uploadDir, path.basename(String(req.params.filename)));
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Video not found" });
    const stat = fs.statSync(filePath);
    const range = req.headers.range;
    if (range) {
      const [startStr, endStr] = range.replace(/bytes=/, "").split("-");
      const start = parseInt(startStr, 10);
      const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": "video/mp4",
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { "Content-Length": stat.size, "Content-Type": "video/mp4" });
      fs.createReadStream(filePath).pipe(res);
    }
  });

  // ─── CLIENT ASSIGNMENTS ────────────────────────────────────────────────────
  app.get("/api/schedules/:id/clients", requireCoach, async (req, res) => {
    try {
      const assignments = await storage.getClientAssignments(Number(req.params.id));
      const clients = await Promise.all(
        assignments.map(async (a) => {
          const u = await storage.getUserById(a.clientId);
          if (!u) return null;
          const { password: _, ...safe } = u;
          return { ...a, user: safe };
        })
      );
      res.json(clients.filter(Boolean));
    } catch (err) {
      res.status(500).json({ error: "Failed to get clients" });
    }
  });

  app.post("/api/schedules/:id/clients", requireCoach, async (req, res) => {
    try {
      const { clientId, startDate } = req.body;
      const existing = await storage.getClientAssignments(Number(req.params.id));
      if (existing.find((a) => a.clientId === clientId)) {
        return res.status(409).json({ error: "Already assigned" });
      }
      const a = await storage.assignClientToSchedule({
        clientId: Number(clientId),
        scheduleId: Number(req.params.id),
        assignedAt: new Date().toISOString(),
        startDate: startDate || null,
      });
      res.json(a);
    } catch (err) {
      res.status(500).json({ error: "Failed to assign client" });
    }
  });

  app.delete("/api/schedules/:id/clients/:clientId", requireCoach, async (req, res) => {
    try {
      await storage.unassignClientFromSchedule(Number(req.params.clientId), Number(req.params.id));
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to unassign client" });
    }
  });

  // ─── COMPLETIONS ───────────────────────────────────────────────────────────
  app.get("/api/completions", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      if (user.role === "coach") {
        res.json(await storage.getAllCompletions());
      } else {
        res.json(await storage.getCompletionsByClient(user.id));
      }
    } catch (err) {
      res.status(500).json({ error: "Failed to get completions" });
    }
  });

  // Returns the most recent completion for the logged-in client matching a given exercise title
  app.get("/api/completions/last-by-title", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const title = req.query.title as string;
      if (!title) return res.json(null);
      // Join with exercises to find by title
      const result = await pool.query(
        `SELECT c.* FROM completions c
         JOIN exercises e ON e.id = c.exercise_id
         WHERE c.client_id = $1 AND LOWER(TRIM(e.title)) = LOWER(TRIM($2))
         ORDER BY c.completed_at DESC LIMIT 1`,
        [user.id, title]
      );
      res.json(result.rows[0] || null);
    } catch (err) {
      res.status(500).json({ error: "Failed to get last completion" });
    }
  });

  app.get("/api/schedules/:id/completions", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      if (!(await canAccessSchedule(user, Number(req.params.id)))) return res.status(404).json({ error: "Not found" });
      const all = await storage.getCompletionsBySchedule(Number(req.params.id));
      res.json(user.role === "coach" ? all : all.filter((c) => c.clientId === user.id));
    } catch (err) {
      res.status(500).json({ error: "Failed to get completions" });
    }
  });

  app.post("/api/completions", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const body = {
        ...req.body,
        clientId: user.id,
        completedAt: new Date().toISOString(),
      };
      if (body.actualSets) body.actualSets = parseInt(body.actualSets);
      if (body.actualReps) body.actualReps = parseInt(body.actualReps);
      if (body.actualWeight) body.actualWeight = parseFloat(body.actualWeight);
      if (body.rating) body.rating = parseInt(body.rating);

      const parsed = insertCompletionSchema.safeParse(body);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
      if (!(await canAccessSchedule(user, parsed.data.scheduleId))) return res.status(403).json({ error: "Not your schedule" });
      res.json(await storage.createCompletion(parsed.data));
    } catch (err) {
      res.status(500).json({ error: "Failed to log completion" });
    }
  });

  app.patch("/api/completions/:id", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const id = Number(req.params.id);
      // Verify the completion belongs to this client (or allow coach)
      if (user.role !== "coach") {
        const existing = await storage.getCompletionsByClient(user.id);
        if (!existing.find((c) => c.id === id)) {
          return res.status(403).json({ error: "Not your completion" });
        }
      }
      // Only these fields can be edited (never clientId, exerciseId or scheduleId)
      const editable = ["actualSets", "actualReps", "actualWeight", "setsData", "notes", "rating"];
      const body: any = {};
      for (const key of editable) if (req.body[key] !== undefined) body[key] = req.body[key];
      if (body.actualSets !== undefined) body.actualSets = parseInt(body.actualSets);
      if (body.actualReps !== undefined) body.actualReps = parseInt(body.actualReps);
      if (body.actualWeight !== undefined) body.actualWeight = parseFloat(body.actualWeight);
      if (body.rating !== undefined) body.rating = parseInt(body.rating);
      const updated = await storage.updateCompletion(id, body);
      if (!updated) return res.status(404).json({ error: "Not found" });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: "Failed to update completion" });
    }
  });

  // Save a schedule exercise to the library (skip if title already exists)
  app.post("/api/exercises/:id/save-to-library", requireCoach, async (req, res) => {
    try {
      const ex = await storage.getExerciseById(Number(req.params.id));
      if (!ex) return res.status(404).json({ error: "Exercise not found" });
      // Check for existing library entry with same title (case-insensitive)
      const existing = await storage.getLibraryExercises();
      const dup = existing.find((e) => e.title.toLowerCase() === ex.title.toLowerCase());
      if (dup) return res.json({ ...dup, alreadyExists: true });
      const libEx = await storage.createLibraryExercise({
        title: ex.title,
        description: ex.description ?? "",
        muscleGroup: ex.muscleGroup ?? "Other",
        defaultSets: ex.sets ?? null,
        defaultReps: ex.reps ?? null,
        durationSeconds: ex.durationSeconds ?? null,
        notes: ex.notes ?? null,
        videoUrl: ex.videoUrl ?? null,
        videoFilename: ex.videoFilename ?? null,
      });
      res.json(libEx);
    } catch (err: any) { res.status(500).json({ error: err.message || "Failed to save" }); }
  });

  // ─── EXERCISE LIBRARY ────────────────────────────────────────────────────────
  app.get("/api/library", requireCoach, async (_req, res) => {
    try {
      res.json(await storage.getLibraryExercises());
    } catch { res.status(500).json({ error: "Failed to get library" }); }
  });

  app.post("/api/library", requireCoach, upload.single("video"), async (req, res) => {
    try {
      const body: any = { ...req.body };
      if (body.defaultSets) body.defaultSets = parseInt(body.defaultSets);
      if (body.defaultReps) body.defaultReps = parseInt(body.defaultReps);
      if (body.durationSeconds) body.durationSeconds = parseInt(body.durationSeconds);
      if (!body.muscleGroup) body.muscleGroup = "Other";
      if (req.file) {
        const { url, filename } = await uploadVideo(req.file);
        body.videoUrl = url;
        body.videoFilename = filename;
      } else if (body.youtubeUrl) {
        body.videoUrl = body.youtubeUrl;
        delete body.youtubeUrl;
      }
      res.json(await storage.createLibraryExercise(body));
    } catch (err: any) { res.status(500).json({ error: err.message || "Failed to create" }); }
  });

  app.patch("/api/library/:id", requireCoach, upload.single("video"), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const body: any = { ...req.body };
      if (body.defaultSets !== undefined) body.defaultSets = body.defaultSets ? parseInt(body.defaultSets) : null;
      if (body.defaultReps !== undefined) body.defaultReps = body.defaultReps ? parseInt(body.defaultReps) : null;
      if (body.durationSeconds !== undefined) body.durationSeconds = body.durationSeconds ? parseInt(body.durationSeconds) : null;
      if (req.file) {
        const { url, filename } = await uploadVideo(req.file);
        body.videoUrl = url;
        body.videoFilename = filename;
      } else if (body.youtubeUrl) {
        body.videoUrl = body.youtubeUrl;
        delete body.youtubeUrl;
      } else if (body.clearVideo === "true") {
        body.videoUrl = null;
        body.videoFilename = null;
      }
      const updated = await storage.updateLibraryExercise(id, body);
      if (!updated) return res.status(404).json({ error: "Not found" });
      res.json(updated);
    } catch (err: any) { res.status(500).json({ error: err.message || "Failed to update" }); }
  });

  app.delete("/api/library/:id", requireCoach, async (req, res) => {
    try {
      await storage.deleteLibraryExercise(Number(req.params.id));
      res.json({ ok: true });
    } catch { res.status(500).json({ error: "Failed to delete" }); }
  });

  // Add library exercise to a schedule (copy as schedule exercise)
  app.post("/api/library/:id/add-to-schedule", requireCoach, async (req, res) => {
    try {
      const lib = await storage.getLibraryExercises();
      const ex = lib.find((e) => e.id === Number(req.params.id));
      if (!ex) return res.status(404).json({ error: "Not found" });
      const { scheduleId, dayOfWeek } = req.body;
      if (!scheduleId || dayOfWeek === undefined) return res.status(400).json({ error: "scheduleId and dayOfWeek required" });
      const created = await storage.createExercise({
        scheduleId: parseInt(scheduleId),
        title: ex.title,
        description: ex.description || undefined,
        dayOfWeek: parseInt(dayOfWeek),
        orderIndex: 0,
        sets: ex.defaultSets || undefined,
        reps: ex.defaultReps || undefined,
        durationSeconds: ex.durationSeconds || undefined,
        notes: ex.notes || undefined,
        videoUrl: ex.videoUrl || undefined,
        videoFilename: ex.videoFilename || undefined,
      });
      res.json(created);
    } catch (err: any) { res.status(500).json({ error: err.message || "Failed to add" }); }
  });

  // ─── COACH PROGRESS OVERVIEW ────────────────────────────────────────────────
  app.get("/api/coach/progress", requireCoach, async (req, res) => {
    try {
      const [clients, allCompletions] = await Promise.all([
        storage.getAllClients(),
        storage.getAllCompletions(),
      ]);

      const result = await Promise.all(
        clients.map(async (client) => {
          const { password: _, ...safeClient } = client;
          const clientScheduleIds = await storage.getClientScheduleIds(client.id);
          const clientCompletions = allCompletions.filter((c) => c.clientId === client.id);

          const scheduleProgress = (
            await Promise.all(
              clientScheduleIds.map(async (sid) => {
                const sched = await storage.getScheduleById(sid);
                if (!sched) return null;
                const exs = await storage.getExercisesBySchedule(sid);
                const schedCompletions = clientCompletions.filter((c) => c.scheduleId === sid);
                const done = schedCompletions.length;

                // Build day-by-day breakdown
                const dayMap = new Map<number, any[]>();
                for (const ex of exs) {
                  if (!dayMap.has(ex.dayOfWeek)) dayMap.set(ex.dayOfWeek, []);
                  const completion = schedCompletions.find((c) => c.exerciseId === ex.id);
                  let setsData = null;
                  if (completion?.setsData) {
                    try { setsData = JSON.parse(completion.setsData); } catch {}
                  }
                  dayMap.get(ex.dayOfWeek)!.push({
                    id: ex.id,
                    title: ex.title,
                    sets: ex.sets,
                    reps: ex.reps,
                    completed: !!completion,
                    setsData,
                    rating: completion?.rating,
                    notes: completion?.notes,
                  });
                }

                const dayBreakdown = Array.from(dayMap.entries())
                  .sort(([a], [b]) => a - b)
                  .map(([dayIndex, exercises]) => ({
                    dayIndex,
                    total: exercises.length,
                    done: exercises.filter((e) => e.completed).length,
                    exercises,
                  }));

                return {
                  schedule: sched,
                  totalExercises: exs.length,
                  completedExercises: done,
                  percent: exs.length > 0 ? Math.round((done / exs.length) * 100) : 0,
                  dayBreakdown,
                };
              })
            )
          ).filter(Boolean);

          return {
            client: safeClient,
            totalCompletions: clientCompletions.length,
            scheduleProgress,
          };
        })
      );

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: "Failed to get progress" });
    }
  });

  // ── Cardio routes ──────────────────────────────────────────
  // Log a cardio session (client)
  app.post("/api/cardio", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const { cardioType, durationMinutes, distanceKm, caloriesBurned, notes, scheduleId, dayOfWeek } = req.body;
      if (!cardioType) return res.status(400).json({ error: "cardioType required" });
      const session = await storage.createCardioSession({
        clientId: user.id,
        scheduleId: scheduleId ? Number(scheduleId) : null,
        cardioType,
        durationMinutes: durationMinutes ? Number(durationMinutes) : null,
        distanceKm: distanceKm ? Number(distanceKm) : null,
        caloriesBurned: caloriesBurned ? Number(caloriesBurned) : null,
        notes: notes || null,
        loggedAt: new Date().toISOString(),
        dayOfWeek: dayOfWeek !== undefined ? Number(dayOfWeek) : null,
      });
      res.json(session);
    } catch (err) {
      res.status(500).json({ error: "Failed to log cardio" });
    }
  });

  // Get my cardio sessions (client)
  app.get("/api/cardio", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const sessions = await storage.getCardioByClient(user.id);
      res.json(sessions);
    } catch (err) {
      res.status(500).json({ error: "Failed to get cardio" });
    }
  });

  // Get cardio sessions for a schedule (coach)
  app.get("/api/schedules/:id/cardio", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      if (!(await canAccessSchedule(user, Number(req.params.id)))) return res.status(404).json({ error: "Not found" });
      const sessions = await storage.getCardioBySchedule(Number(req.params.id));
      res.json(user.role === "coach" ? sessions : sessions.filter((c) => c.clientId === user.id));
    } catch (err) {
      res.status(500).json({ error: "Failed to get cardio" });
    }
  });

  // Get all cardio for a client (coach progress view)
  app.get("/api/clients/:id/cardio", requireCoach, async (req, res) => {
    try {
      const sessions = await storage.getCardioByClient(Number(req.params.id));
      res.json(sessions);
    } catch (err) {
      res.status(500).json({ error: "Failed to get cardio" });
    }
  });

  // Delete a cardio session
  app.delete("/api/cardio/:id", requireAuth, async (req, res) => {
    try {
      const user = req.user as any;
      const id = Number(req.params.id);
      if (user.role !== "coach") {
        const mine = await storage.getCardioByClient(user.id);
        if (!mine.find((c) => c.id === id)) return res.status(403).json({ error: "Not your cardio session" });
      }
      await storage.deleteCardioSession(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete cardio" });
    }
  });
}
