import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ProjectError, ProjectStore, projectDatabasePath, type SchoolUser } from "../src/lib/project-store";

const isStatus = (status: number) => (error: unknown) => error instanceof ProjectError && error.status === status;
test("opening a new school database leaves it empty until the app explicitly sets up school accounts", async () => {
  const store = new ProjectStore(":memory:");
  try {
    assert.equal(store.initialized(), false);
    assert.equal(store.authenticate("old-cookie"), null);
    assert.equal(store.get("Course", "missing"), null);
    await assert.rejects(store.login("admin", "password123"), isStatus(409));
    assert.equal(store.connection.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get()?.n, 0);
    await store.setup({ username: "admin", name: "School", password: "password123", role: "administrator" }, true);
    assert.equal(store.initialized(), true);
  } finally { store.close(); }
});

async function school(store: ProjectStore) {
  const admin = await store.setup({ username: "admin", name: "School admin", password: "independent-password", role: "administrator" }, true);
  const save = (type: string, id: string, data: object) => store.save(admin, { type, id, data, version: 0 });
  save("Semester", "term", { name: "Autumn", start: "2026-09-01" });
  save("Homeroom", "home-a", { name: "Class A" }); save("Homeroom", "home-b", { name: "Class B" });
  save("Course", "science", { name: "Science", type: "elective" }); save("Course", "music", { name: "Music", type: "club" });
  const create = (username: string, role: string, homeroomId?: string) => store.createUser(admin, { username, name: username, password: "school-password", role, ...(homeroomId ? { homeroomId } : {}) });
  const teacher = await create("teacher", "teacher"), otherTeacher = await create("other-teacher", "teacher");
  const homeroom = await create("homeroom", "homeroom", "home-a");
  const student = await create("student", "student", "home-a"), otherStudent = await create("other-student", "student", "home-b");
  const unrelated = await create("unrelated", "student", "home-b");
  save("TeachingAssignment", "ta", { teacherId: teacher.id, courseId: "science" });
  save("TeachingAssignment", "tb", { teacherId: otherTeacher.id, courseId: "music" });
  for (const [id, user, courseId] of [["ea",student,"science"],["eb",otherStudent,"science"],["ec",unrelated,"music"]] as const) save("Enrollment", id, { studentId: user.id, courseId, semesterId: "term" });
  for (const user of [student,otherStudent,unrelated]) save("StudentProfile", user.id, { studentId:user.id, name:user.name });
  return { admin,teacher,otherTeacher,homeroom,student,otherStudent,unrelated };
}

test("each school has a physically separate SQLite file with independent accounts, sessions and durable records", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "independent-schools-"));
  const aPath = path.join(directory,"a.sqlite"), bPath = path.join(directory,"b.sqlite");
  let a = new ProjectStore(aPath); const b = new ProjectStore(bPath);
  try {
    await assert.rejects(a.setup({username:"admin",name:"Admin",password:"password123",role:"administrator"},false),isStatus(403));
    const adminA = await a.setup({username:"admin",name:"School A",password:"password123",role:"administrator"},true);
    await b.setup({username:"admin",name:"School B",password:"otherpassword",role:"administrator"},true);
    await assert.rejects(a.setup({username:"second",name:"Second",password:"password123",role:"administrator"},true),isStatus(409));
    const login = await a.login("admin","password123");
    assert.equal(a.authenticate(login.token)?.name,"School A"); assert.equal(b.authenticate(login.token),null);
    await assert.rejects(b.login("admin","password123"),isStatus(401));
    a.save(adminA,{type:"Course",id:"course",data:{name:"Private to A"},version:0});
    assert.equal(b.get("Course","course"),null);
    const stored = a.connection.prepare("SELECT token_hash FROM school_sessions").get();
    assert.notEqual(stored?.token_hash,login.token);
    a.close(); a = new ProjectStore(aPath);
    assert.equal(a.get("Course","course")?.data.name,"Private to A");
    assert.ok(a.authenticate(login.token)); a.logout(login.token); assert.equal(a.authenticate(login.token),null);
    assert.throws(()=>projectDatabasePath("../escape",randomUUID()),isStatus(400));
  } finally { a.close(); b.close(); await rm(directory,{recursive:true,force:true}); }
});

test("school roles enforce course, student, homeroom and draft boundaries and optimistic save versions", async () => {
  const store = new ProjectStore(":memory:");
  try {
    const {admin,teacher,otherTeacher,homeroom,student,otherStudent,unrelated} = await school(store);
    assert.deepEqual(store.list(teacher,"Course").map(row=>row.id),["science"]);
    assert.deepEqual(store.list(student,"StudentProfile").map(row=>row.id),[student.id]);
    assert.deepEqual(store.list(homeroom,"StudentProfile").map(row=>row.id),[student.id]);
    assert.equal(store.list(teacher,"StudentProfile").some(row=>row.id===unrelated.id),false);
    assert.equal(store.users(otherTeacher).some(user=>user.id===student.id),false);
    await assert.rejects(store.createUser(teacher,{username:"hijack",name:"Hijack",password:"password123",role:"administrator"}),isStatus(403));
    assert.throws(()=>store.save(student,{type:"Course",id:"forbidden",data:{name:"No"},version:0}),isStatus(403));
    store.save(student,{type:"Goal",id:"goal",data:{studentId:student.id,text:"Learn"},version:0});
    assert.throws(()=>store.save(student,{type:"Goal",id:"goal",data:{studentId:otherStudent.id,text:"Changed owner"},version:1}),isStatus(403));
    assert.throws(()=>store.save(student,{type:"Goal",id:"goal",data:{studentId:student.id,text:"Stale"},version:0}),isStatus(409));
    assert.equal(store.get("Goal","goal")?.data.text,"Learn");
    store.save(teacher,{type:"LessonDraft",id:"draft",data:{teacherId:teacher.id,courseId:"science",notes:"Not submitted"},version:0});
    assert.equal(store.list(otherTeacher,"LessonDraft").length,0); assert.equal(store.list(student,"LessonDraft").length,0);
    assert.equal(store.list(admin,"LessonDraft").length,1);
  } finally { store.close(); }
});

test("confirmed lessons generate unique follow-ups and corrections cancel obsolete tasks without exposing other students", async () => {
  const store = new ProjectStore(":memory:");
  try {
    const {teacher,otherTeacher,homeroom,student,otherStudent} = await school(store);
    const input = {semesterId:"term",courseId:"science",date:"2026-11-17",students:[{studentId:student.id,attendance:"absent",stars:5},{studentId:otherStudent.id,attendance:"present",stars:6}],version:0};
    assert.throws(()=>store.submitLesson(otherTeacher,input),isStatus(403));
    assert.throws(()=>store.submitLesson(teacher,{...input,students:[]}),isStatus(400));
    const lesson = store.submitLesson(teacher,input);
    assert.equal((lesson.data.students as {stars:number|null}[])[0].stars,null);
    assert.equal(store.list(student,"LessonRecord").length,1);
    assert.equal((store.list(student,"LessonRecord")[0].data.students as unknown[]).length,1);
    assert.equal((store.list(homeroom,"LessonRecord")[0].data.students as unknown[]).length,1);
    assert.equal(store.list(student,"FollowUpTask").length,0);
    let tasks = store.list(homeroom,"FollowUpTask"); assert.equal(tasks.length,1); assert.equal(tasks[0].data.kind,"absence");
    assert.throws(()=>store.submitLesson(teacher,input),isStatus(409));
    store.submitLesson(teacher,{...input,version:1});
    assert.equal(store.list(homeroom,"FollowUpTask").length,1);
    tasks = store.list(homeroom,"FollowUpTask");
    assert.throws(()=>store.completeFollowUp(otherTeacher,{id:tasks[0].id,version:tasks[0].version,action:"Checked",date:"2026-11-17"}),isStatus(403));
    const completed=store.completeFollowUp(homeroom,{id:tasks[0].id,version:tasks[0].version,action:"Called parent",date:"2026-11-17"});
    assert.equal(completed.data.status,"completed"); assert.ok(Date.parse(String(completed.data.completedAt)));
    store.submitLesson(teacher,{...input,version:2,students:input.students.map(entry=>({...entry,attendance:"present",stars:5}))});
    assert.equal(store.list(homeroom,"FollowUpTask")[0].data.status,"cancelled");
  } finally { store.close(); }
});

test("photos persist inside each project's SQLite file, enforce school access, and deduplicate whole-batch retries", async () => {
  const store = new ProjectStore(":memory:");
  try {
    const {admin,teacher,otherTeacher,student} = await school(store);
    const file = {mime:"image/png",bytes:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII=","base64")};
    const input={batchId:randomUUID(),courseId:"science",semesterId:"term",lessonDate:"2026-11-17",caption:"Classroom",nominated:true};
    const photos=store.uploadPhotos(teacher,input,[file,file]); assert.equal(photos.length,2);
    assert.equal(store.uploadPhotos(teacher,input,[file,file]).length,2);
    assert.equal(store.connection.prepare("SELECT count(*) AS n FROM upload_batches").get()?.n,1);
    assert.equal(store.connection.prepare("SELECT count(*) AS n FROM photos").get()?.n,2);
    assert.ok(Buffer.from(store.photo(student,String(photos[0].id)).bytes as Uint8Array).equals(file.bytes));
    assert.throws(()=>store.photo(otherTeacher,String(photos[0].id)),isStatus(404));
    assert.throws(()=>store.uploadPhotos(teacher,{...input,caption:"Different"},[file]),isStatus(409));
    assert.throws(()=>store.uploadPhotos(student,{...input,batchId:randomUUID()},[file]),isStatus(403));
    assert.throws(()=>store.uploadPhotos(teacher,{...input,batchId:randomUUID()},[{mime:"image/png",bytes:Buffer.from("fake")}]),isStatus(400));
    assert.throws(()=>store.moderatePhoto(teacher,{id:photos[0].id,caption:"No",approved:true}),isStatus(403));
    assert.equal(store.moderatePhoto(admin,{id:photos[0].id,caption:"Approved",approved:true})?.approved,1);
  } finally { store.close(); }
});

test("surveys enforce publication locks, enrollment, required answers and one response per school student", async () => {
  const store = new ProjectStore(":memory:");
  try {
    const {admin,student,unrelated} = await school(store);
    const definition={courseId:"science",status:"draft",questions:[{id:"rating",type:"rating",label:"How was the lesson?",required:true}]};
    store.save(admin,{type:"Survey",id:"survey",data:definition,version:0});
    const response={type:"SurveyResponse",id:`survey:science:${student.id}`,data:{surveyId:"survey",courseId:"science",studentId:student.id,answers:{rating:5}},version:0};
    assert.throws(()=>store.save(student,response),isStatus(403));
    store.save(admin,{type:"Survey",id:"survey",data:{...definition,status:"published"},version:1});
    assert.throws(()=>store.save(admin,{type:"Survey",id:"survey",data:{...definition,status:"published",questions:[]},version:2}));
    assert.throws(()=>store.save(unrelated,{...response,id:`survey:science:${unrelated.id}`,data:{...response.data,studentId:unrelated.id}}),isStatus(403));
    assert.throws(()=>store.save(student,{...response,data:{...response.data,answers:{}}}),isStatus(400));
    assert.throws(()=>store.save(student,{...response,data:{...response.data,answers:{rating:6}}}),isStatus(400));
    store.save(student,response);
    assert.throws(()=>store.save(student,{...response,version:1}),isStatus(409));
    assert.equal(store.list(student,"SurveyResponse").length,1);
    assert.equal(store.list(unrelated,"SurveyResponse").length,0);
  } finally { store.close(); }
});
