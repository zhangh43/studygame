import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual, promisify } from "node:util";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
const scrypt = promisify(scryptCallback);
export const schoolRoles = ["administrator", "teacher", "homeroom", "student"];
export const entityTypes = ["School", "Semester", "Homeroom", "Course", "TeachingAssignment", "StudentProfile", "Enrollment", "LessonDraft", "LessonRecord", "FollowUpTask", "GrowthFeedback", "Goal", "Reflection", "ProjectSubmission", "Survey", "SurveyResponse", "RankingSettings", "ReportingSnapshot"];
export class ProjectError extends Error {
    status;
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}
function fail(message, status = 400) { throw new ProjectError(message, status); }
const accountInput = z.object({ username: z.string().trim().toLowerCase().min(1).max(254), name: z.string().trim().min(1).max(80), password: z.string().min(8).max(200), role: z.enum(schoolRoles), homeroomId: z.string().max(150).nullable().optional() }).strict();
const identifier = z.string().min(1).max(150).regex(/^[\p{L}\p{N}_.:-]+$/u);
export const recordInput = z.object({ type: z.enum(entityTypes), id: identifier, data: z.record(z.string(), z.unknown()), version: z.number().int().nonnegative() }).strict();
const hashToken = (value) => createHash("sha256").update(value).digest("hex");
async function passwordHash(password) {
    const salt = randomBytes(16).toString("hex");
    return `scrypt:${salt}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}
async function passwordMatches(password, hash) {
    const [, salt, expected] = hash.split(":");
    const actual = await scrypt(password, salt, 64);
    const target = Buffer.from(expected, "hex");
    return actual.length === target.length && timingSafeEqual(actual, target);
}
export class ProjectStore {
    connection;
    constructor(filename) {
        if (filename !== ":memory:")
            mkdirSync(path.dirname(filename), { recursive: true });
        this.connection = new DatabaseSync(filename);
        this.connection.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;");
    }
    // New projects contain no application schema. Install the supported backend
    // only when the student-built application explicitly creates its first account.
    ensureSchema() {
        this.connection.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS school_users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('administrator','teacher','homeroom','student')),
        homeroom_id TEXT, disabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS school_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES school_users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS login_attempts (username TEXT PRIMARY KEY, attempts INTEGER NOT NULL, started_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS records (type TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(type,id));
      CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, course_id TEXT NOT NULL, semester_id TEXT NOT NULL, lesson_date TEXT NOT NULL, uploader_id TEXT NOT NULL REFERENCES school_users(id), batch_id TEXT NOT NULL, caption TEXT NOT NULL, nominated INTEGER NOT NULL, approved INTEGER NOT NULL DEFAULT 0, mime TEXT NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS photos_course ON photos(course_id,lesson_date);
      CREATE TABLE IF NOT EXISTS upload_batches (id TEXT PRIMARY KEY, uploader_id TEXT NOT NULL REFERENCES school_users(id), fingerprint TEXT NOT NULL, created_at TEXT NOT NULL);
    `);
    }
    close() { this.connection.close(); }
    atomic(action) {
        this.connection.exec("BEGIN IMMEDIATE");
        try {
            const result = action();
            this.connection.exec("COMMIT");
            return result;
        }
        catch (error) {
            this.connection.exec("ROLLBACK");
            throw error;
        }
    }
    hasSchema() { return Boolean(this.connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='school_users'").get()); }
    initialized() { return this.hasSchema() && Boolean(this.connection.prepare("SELECT 1 FROM school_users LIMIT 1").get()); }
    user(id) {
        return this.connection.prepare(`SELECT id,username,name,role,homeroom_id AS homeroomId FROM school_users WHERE id=? AND disabled=0`).get(id) ?? null;
    }
    authenticate(token) {
        if (!token || !this.initialized())
            return null;
        const session = this.connection.prepare("SELECT user_id FROM school_sessions WHERE token_hash=? AND expires_at>?").get(hashToken(token), Date.now());
        return session ? this.user(session.user_id) : null;
    }
    async setup(input, owner) {
        if (!owner)
            fail("Only the project creator can set up the first school administrator.", 403);
        const parsed = accountInput.parse(input);
        if (parsed.role !== "administrator")
            fail("The first school account must be an administrator.");
        const hash = await passwordHash(parsed.password);
        this.ensureSchema();
        return this.atomic(() => {
            if (this.initialized())
                fail("This school is already configured.", 409);
            const id = randomUUID();
            this.connection.prepare("INSERT INTO school_users(id,username,name,password_hash,role) VALUES (?,?,?,?,?)").run(id, parsed.username, parsed.name, hash, parsed.role);
            return this.user(id);
        });
    }
    async login(username, password) {
        if (!this.initialized())
            fail("This school has not been set up yet.", 409);
        username = z.string().trim().toLowerCase().min(1).max(254).parse(username);
        z.string().min(1).max(200).parse(password);
        const now = Date.now();
        const attempts = this.connection.prepare("SELECT attempts,started_at FROM login_attempts WHERE username=?").get(username);
        if (attempts && now - Number(attempts.started_at) < 900000 && Number(attempts.attempts) >= 10)
            fail("Too many sign-in attempts. Try again in 15 minutes.", 429);
        this.connection.prepare(`INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(username) DO UPDATE SET attempts=CASE WHEN ?-started_at>=900000 THEN 1 ELSE attempts+1 END,started_at=CASE WHEN ?-started_at>=900000 THEN ? ELSE started_at END`).run(username, now, now, now, now);
        const row = this.connection.prepare("SELECT id,password_hash FROM school_users WHERE username=? AND disabled=0").get(username);
        // Run scrypt for nonexistent users too, to avoid exposing account existence.
        const valid = await passwordMatches(password, row?.password_hash ?? "scrypt:00000000000000000000000000000000:" + "00".repeat(64));
        const user = row && this.user(row.id);
        if (!valid || !user)
            fail("Incorrect school username or password.", 401);
        this.connection.prepare("DELETE FROM login_attempts WHERE username=?").run(username);
        const token = randomBytes(32).toString("base64url");
        this.connection.prepare("DELETE FROM school_sessions WHERE expires_at<=?").run(now);
        this.connection.prepare("INSERT INTO school_sessions VALUES (?,?,?)").run(hashToken(token), user.id, now + 7 * 86400000);
        return { user, token };
    }
    logout(token) { if (token && this.initialized())
        this.connection.prepare("DELETE FROM school_sessions WHERE token_hash=?").run(hashToken(token)); }
    async createUser(actor, input) {
        if (actor.role !== "administrator")
            fail("School administrator access required.", 403);
        const parsed = accountInput.parse(input);
        if (parsed.homeroomId && !this.get("Homeroom", parsed.homeroomId))
            fail("Homeroom does not exist.");
        const hash = await passwordHash(parsed.password);
        const id = randomUUID();
        try {
            this.connection.prepare("INSERT INTO school_users(id,username,name,password_hash,role,homeroom_id) VALUES (?,?,?,?,?,?)").run(id, parsed.username, parsed.name, hash, parsed.role, parsed.homeroomId ?? null);
        }
        catch (error) {
            if (error instanceof Error && error.message.includes("UNIQUE"))
                fail("School username already exists.", 409);
            throw error;
        }
        return this.user(id);
    }
    users(actor) {
        const users = this.connection.prepare("SELECT id FROM school_users WHERE disabled=0 ORDER BY name").all().map(row => this.user(row.id));
        return users.filter(user => actor.role === "administrator" || user.id === actor.id || (user.role === "student" && this.studentVisible(actor, user.id)));
    }
    get(type, id) {
        if (!this.hasSchema())
            return null;
        const row = this.connection.prepare('SELECT type,id,data,version,updated_at AS updatedAt FROM records WHERE type=? AND id=?').get(type, id);
        return row ? { ...row, data: JSON.parse(row.data) } : null;
    }
    all(type) { return this.connection.prepare("SELECT id FROM records WHERE type=? ORDER BY updated_at,id").all(type).map(row => this.get(type, row.id)); }
    assigned(actor, courseId) {
        return actor.role === "administrator" || (actor.role === "teacher" && this.all("TeachingAssignment").some(record => record.data.teacherId === actor.id && record.data.courseId === courseId));
    }
    enrolled(studentId, courseId) { return this.all("Enrollment").some(record => record.data.studentId === studentId && record.data.courseId === courseId); }
    studentVisible(actor, studentId) {
        if (typeof studentId !== "string")
            return false;
        const student = this.user(studentId);
        if (!student || student.role !== "student")
            return false;
        return actor.role === "administrator" || actor.id === studentId || (actor.role === "homeroom" && Boolean(actor.homeroomId) && actor.homeroomId === student.homeroomId) || (actor.role === "teacher" && this.all("Enrollment").some(record => record.data.studentId === studentId && this.assigned(actor, record.data.courseId)));
    }
    courseVisible(actor, courseId) {
        return this.assigned(actor, courseId) || (actor.role === "student" && this.enrolled(actor.id, courseId)) || (actor.role === "homeroom" && this.all("Enrollment").some(record => record.data.courseId === courseId && this.studentVisible(actor, record.data.studentId)));
    }
    visible(actor, record) {
        if (actor.role === "administrator")
            return true;
        const { type, data, id } = record;
        if (["School", "Semester"].includes(type))
            return true;
        if (type === "Homeroom")
            return actor.homeroomId === id;
        if (type === "Course")
            return this.courseVisible(actor, id);
        if (type === "TeachingAssignment")
            return data.teacherId === actor.id;
        if (type === "LessonDraft")
            return data.teacherId === actor.id;
        if (type === "FollowUpTask")
            return actor.role === "homeroom" && this.studentVisible(actor, data.studentId);
        if (["Enrollment", "GrowthFeedback"].includes(type))
            return this.studentVisible(actor, data.studentId) && this.courseVisible(actor, data.courseId);
        if (["StudentProfile", "Goal", "Reflection", "ProjectSubmission"].includes(type))
            return this.studentVisible(actor, data.studentId);
        if (type === "LessonRecord")
            return this.courseVisible(actor, data.courseId);
        if (type === "Survey")
            return data.status !== "draft" && this.courseVisible(actor, data.courseId);
        if (type === "SurveyResponse")
            return data.studentId === actor.id;
        return false;
    }
    list(actor, type) {
        z.enum(entityTypes).parse(type);
        return this.all(type).filter(record => this.visible(actor, record)).map(record => {
            if (record.type === "LessonRecord" && ["homeroom", "student"].includes(actor.role))
                return { ...record, data: { ...record.data, students: record.data.students.filter(student => this.studentVisible(actor, student.studentId)) } };
            return record;
        });
    }
    put(type, id, data, version) {
        const current = this.get(type, id);
        if ((current?.version ?? 0) !== version)
            fail("This record changed. Reload before saving again.", 409);
        const now = new Date().toISOString();
        this.connection.prepare(`INSERT INTO records VALUES (?,?,?,?,?) ON CONFLICT(type,id) DO UPDATE SET data=excluded.data,version=excluded.version,updated_at=excluded.updated_at`).run(type, id, JSON.stringify(data), version + 1, now);
        return this.get(type, id);
    }
    save(actor, input) {
        const { type, id, data, version } = recordInput.parse(input);
        if (JSON.stringify(data).length > 500000)
            fail("Record is too large.", 413);
        if (["LessonRecord", "FollowUpTask"].includes(type))
            fail("Use submitLesson or completeFollowUp for classroom records and tasks.");
        const current = this.get(type, id);
        // Apply permissions to both old and new relationships, preventing reassignment attacks.
        const canWrite = (value) => actor.role === "administrator" ||
            (type === "LessonDraft" && this.assigned(actor, value.courseId) && value.teacherId === actor.id) ||
            (type === "GrowthFeedback" && this.assigned(actor, value.courseId) && this.studentVisible(actor, value.studentId)) ||
            (["Goal", "Reflection", "ProjectSubmission", "StudentProfile"].includes(type) && actor.role === "student" && value.studentId === actor.id) ||
            (type === "SurveyResponse" && actor.role === "student" && value.studentId === actor.id);
        if (!canWrite(data) || (current && !canWrite(current.data)))
            fail("You cannot edit this school record.", 403);
        for (const [field, target] of [["courseId", "Course"], ["semesterId", "Semester"], ["homeroomId", "Homeroom"]]) {
            if (data[field] !== undefined && (typeof data[field] !== "string" || !this.get(target, data[field])))
                fail(`Unknown ${field}.`);
        }
        if (data.studentId !== undefined && (typeof data.studentId !== "string" || this.user(data.studentId)?.role !== "student"))
            fail("Unknown studentId.");
        if (type === "StudentProfile" && id !== data.studentId)
            fail("Student profile ID must equal studentId.");
        if (type === "TeachingAssignment" && (typeof data.teacherId !== "string" || this.user(data.teacherId)?.role !== "teacher" || !data.courseId))
            fail("A teaching assignment needs a course and a school teacher.");
        if (type === "Enrollment" && (!data.studentId || !data.courseId))
            fail("Enrollment needs a student and course.");
        if (type === "Enrollment" && this.all(type).some(row => row.id !== id && row.data.studentId === data.studentId && row.data.courseId === data.courseId && row.data.semesterId === data.semesterId))
            fail("This student is already enrolled in this course and semester.", 409);
        if (type === "TeachingAssignment" && this.all(type).some(row => row.id !== id && row.data.teacherId === data.teacherId && row.data.courseId === data.courseId))
            fail("This teacher is already assigned to this course.", 409);
        if (type === "GrowthFeedback" && !this.enrolled(String(data.studentId), data.courseId))
            fail("This student is not enrolled in the feedback course.");
        if (type === "StudentProfile" && data.studentNumber !== undefined && typeof data.studentNumber !== "string")
            fail("Student numbers must be strings, preserving leading zeros.");
        if (type === "Survey") {
            const survey = z.object({ courseId: identifier, status: z.enum(["draft", "published", "closed"]), questions: z.array(z.object({ id: identifier, type: z.enum(["rating", "single", "multiple", "text"]), label: z.string().trim().min(1).max(1000), required: z.boolean().default(false), options: z.array(z.string().min(1).max(300)).min(1).max(50).optional(), min: z.number().int().min(1).default(1), max: z.number().int().max(10).default(5) }).passthrough()).max(100) }).passthrough().parse(data);
            if (survey.status !== "draft" && !survey.questions.length)
                fail("Add questions before publishing a survey.");
            if (new Set(survey.questions.map(question => question.id)).size !== survey.questions.length)
                fail("Survey question identifiers must be unique.");
            if (survey.questions.some(question => question.min > question.max || ["single", "multiple"].includes(question.type) && !question.options?.length))
                fail("Survey rating ranges or choices are invalid.");
        }
        if (type === "Survey" && current && current.data.status !== "draft") {
            const oldDefinition = { ...current.data }, newDefinition = { ...data };
            delete oldDefinition.status; delete newDefinition.status;
            if (!isDeepStrictEqual(oldDefinition, newDefinition) || !["published", "closed"].includes(String(data.status)))
                fail("Published survey questions are locked. Copy the survey to revise it.");
        }
        if (type === "SurveyResponse") {
            const survey = typeof data.surveyId === "string" && this.get("Survey", data.surveyId);
            if (!survey || survey.data.status !== "published" || survey.data.courseId !== data.courseId || !this.enrolled(String(data.studentId), data.courseId))
                fail("This survey is not open for this student and course.", 403);
            if (id !== `${data.surveyId}:${data.courseId}:${data.studentId}` || current)
                fail("Only one response per student, course and survey is allowed.", 409);
            const answers = z.record(z.string(), z.unknown()).parse(data.answers);
            const questions = survey.data.questions;
            if (Object.keys(answers).some(key => !questions.some(question => question.id === key)))
                fail("Answer contains an unknown question.");
            for (const question of questions) {
                const value = answers[question.id];
                const empty = value === undefined || value === null || typeof value === "string" && !value.trim() || Array.isArray(value) && !value.length;
                if (empty) {
                    if (question.required)
                        fail("Complete every required survey question.");
                    continue;
                }
                const valid = question.type === "rating" ? typeof value === "number" && Number.isInteger(value) && value >= (question.min ?? 1) && value <= (question.max ?? 5) : question.type === "single" ? typeof value === "string" && question.options?.includes(value) : question.type === "multiple" ? Array.isArray(value) && new Set(value).size === value.length && value.every(answer => typeof answer === "string" && question.options?.includes(answer)) : typeof value === "string" && value.length <= 10000;
                if (!valid)
                    fail("A survey answer does not match its question.");
            }
        }
        return this.atomic(() => this.put(type, id, data, version));
    }
    submitLesson(actor, input) {
        const parsed = z.object({ semesterId: identifier, courseId: identifier, date: z.iso.date(), students: z.array(z.object({ studentId: identifier, attendance: z.enum(["present", "absent"]).default("present"), stars: z.number().int().min(1).max(6).nullable().default(5) }).strict()).max(500), version: z.number().int().nonnegative() }).strict().parse(input);
        if (!this.assigned(actor, parsed.courseId))
            fail("This course is not assigned to you.", 403);
        if (!this.get("Course", parsed.courseId) || !this.get("Semester", parsed.semesterId))
            fail("Course or semester is missing.");
        const roster = new Set(this.all("Enrollment").filter(row => row.data.courseId === parsed.courseId && (!row.data.semesterId || row.data.semesterId === parsed.semesterId)).map(row => row.data.studentId));
        if (!roster.size)
            fail("Add a named student roster before submitting attendance.");
        const students = parsed.students.map(student => ({ ...student, stars: student.attendance === "absent" ? null : student.stars ?? 5 }));
        if (students.length !== roster.size || new Set(students.map(student => student.studentId)).size !== roster.size || students.some(student => !roster.has(student.studentId)))
            fail("Attendance must contain every enrolled student exactly once.");
        const id = `${parsed.semesterId}:${parsed.courseId}:${parsed.date}`;
        return this.atomic(() => {
            const record = this.put("LessonRecord", id, { semesterId: parsed.semesterId, courseId: parsed.courseId, date: parsed.date, students, submittedBy: actor.id, status: "confirmed" }, parsed.version);
            const desired = new Set();
            for (const student of students) {
                const kind = student.attendance === "absent" ? "absence" : student.stars === 6 ? "praise" : student.stars <= 3 ? "improvement" : null;
                if (!kind)
                    continue;
                const taskId = `${id}:${student.studentId}:${kind}`;
                desired.add(taskId);
                const existing = this.get("FollowUpTask", taskId);
                const due = new Date(`${parsed.date}T00:00:00Z`);
                due.setUTCDate(due.getUTCDate() + 1);
                this.put("FollowUpTask", taskId, { ...existing?.data, lessonId: id, studentId: student.studentId, courseId: parsed.courseId, kind, dueDate: kind === "absence" ? null : due.toISOString().slice(0, 10), status: existing?.data.status === "completed" ? "completed" : "pending", completedAt: existing?.data.status === "completed" ? existing.data.completedAt : null, completedBy: existing?.data.status === "completed" ? existing.data.completedBy : null }, existing?.version ?? 0);
            }
            for (const task of this.all("FollowUpTask").filter(task => task.data.lessonId === id && !desired.has(task.id) && task.data.status !== "cancelled"))
                this.put("FollowUpTask", task.id, { ...task.data, status: "cancelled" }, task.version);
            return record;
        });
    }
    completeFollowUp(actor, input) {
        const parsed = z.object({ id: identifier, version: z.number().int().positive(), action: z.string().trim().min(1).max(1000), date: z.iso.date(), notes: z.string().max(4000).default("") }).strict().parse(input);
        return this.atomic(() => {
            const task = this.get("FollowUpTask", parsed.id);
            if (!task || !(actor.role === "administrator" || actor.role === "homeroom" && this.studentVisible(actor, task.data.studentId)))
                fail("Follow-up is not assigned to your homeroom.", 403);
            if (task.data.status !== "pending")
                fail("This task is already completed or cancelled.", 409);
            return this.put("FollowUpTask", parsed.id, { ...task.data, status: "completed", action: parsed.action, date: parsed.date, notes: parsed.notes, completedAt: new Date().toISOString(), completedBy: actor.id }, parsed.version);
        });
    }
    photoMetadata(actor) {
        return this.connection.prepare(`SELECT id,course_id AS courseId,semester_id AS semesterId,lesson_date AS lessonDate,uploader_id AS uploaderId,batch_id AS batchId,caption,nominated,approved,mime,created_at AS createdAt FROM photos ORDER BY created_at DESC`).all().filter(photo => this.courseVisible(actor, photo.courseId));
    }
    photo(actor, id) {
        const row = this.connection.prepare("SELECT * FROM photos WHERE id=?").get(id);
        if (!row || !this.courseVisible(actor, row.course_id))
            fail("Photo not found.", 404);
        return row;
    }
    uploadPhotos(actor, input, files) {
        const data = z.object({ batchId: z.uuid(), courseId: identifier, semesterId: identifier, lessonDate: z.iso.date(), caption: z.string().max(1000), nominated: z.boolean() }).strict().parse(input);
        if (!this.assigned(actor, data.courseId))
            fail("You cannot upload photos to this course.", 403);
        if (!this.get("Course", data.courseId) || !this.get("Semester", data.semesterId))
            fail("Course or semester is missing.");
        if (files.length < 1 || files.length > 12)
            fail("Select 1–12 photos.");
        const hashes = files.map(file => {
            if (!file.bytes.length || file.bytes.length > 8 * 1024 * 1024)
                fail("Each photo must be at most 8 MB.");
            const b = file.bytes;
            const valid = file.mime === "image/jpeg" ? b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff : file.mime === "image/png" ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : file.mime === "image/webp" ? b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" : false;
            if (!valid)
                fail("Only valid JPG, PNG and WEBP photos are accepted.");
            return createHash("sha256").update(b).digest("hex");
        });
        const fingerprint = hashToken(JSON.stringify({ ...data, hashes }));
        return this.atomic(() => {
            const batch = this.connection.prepare("SELECT * FROM upload_batches WHERE id=?").get(data.batchId);
            if (batch) {
                if (batch.uploader_id !== actor.id || batch.fingerprint !== fingerprint)
                    fail("Batch identifier already used for a different upload.", 409);
            }
            else {
                const now = new Date().toISOString();
                this.connection.prepare("INSERT INTO upload_batches VALUES (?,?,?,?)").run(data.batchId, actor.id, fingerprint, now);
                files.forEach((file, index) => this.connection.prepare("INSERT INTO photos(id,course_id,semester_id,lesson_date,uploader_id,batch_id,caption,nominated,mime,sha256,bytes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), data.courseId, data.semesterId, data.lessonDate, actor.id, data.batchId, data.caption, Number(data.nominated), file.mime, hashes[index], file.bytes, now));
            }
            return this.photoMetadata(actor).filter(photo => photo.batchId === data.batchId);
        });
    }
    moderatePhoto(actor, input) {
        if (actor.role !== "administrator")
            fail("School administrator access required.", 403);
        const data = z.object({ id: z.uuid(), caption: z.string().max(1000), approved: z.boolean() }).strict().parse(input);
        if (!this.connection.prepare("UPDATE photos SET caption=?,approved=? WHERE id=?").run(data.caption, Number(data.approved), data.id).changes)
            fail("Photo not found.", 404);
        return this.photoMetadata(actor).find(photo => photo.id === data.id);
    }
}
