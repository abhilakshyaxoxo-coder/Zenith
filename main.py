import os, tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

import jwt, psycopg
from fastapi import FastAPI, Depends, UploadFile, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPBearer
from pydantic import BaseModel, Field

import db, noah

app = FastAPI(title="Noah")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
bearer = HTTPBearer()

@app.exception_handler(ValueError)
def bad_request(_, e):
    return JSONResponse({"detail": str(e)}, 400)

@app.exception_handler(PermissionError)
def not_found(_, e):
    return JSONResponse({"detail": str(e)}, 404)


class User(BaseModel):
    name: str = ""
    email: str
    password: str = Field(min_length=6)

class Chat(BaseModel):
    message: str
    session_id: int | None = None

class Study(BaseModel):
    topic: str = ""
    level: Literal["Easy", "Medium", "Hard"] = "Easy"
    count: int = Field(5, ge=1, le=10)

class Reply(BaseModel):
    question_id: int
    answer: str

class PlanReq(BaseModel):
    exam_date: date
    hours: int = Field(2, ge=1, le=10)


def token(uid):
    exp = datetime.now(timezone.utc) + timedelta(days=7)
    return {"token": jwt.encode({"sub": str(uid), "exp": exp}, os.environ["JWT_SECRET"], "HS256")}

def current(cred=Depends(bearer)):
    try:
        return int(jwt.decode(cred.credentials, os.environ["JWT_SECRET"], ["HS256"])["sub"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Invalid token")

@app.post("/auth/signup")
def signup(u: User):
    try:
        return token(db.create_user(u.name, u.email, u.password))
    except psycopg.errors.UniqueViolation:
        raise HTTPException(409, "Email already registered")

@app.post("/auth/login")
def login(u: User):
    uid = db.login(u.email, u.password)
    if not uid:
        raise HTTPException(401, "Wrong email or password")
    return token(uid)


@app.post("/documents")
def upload(file: UploadFile, kind: str = Form("notes"), uid: int = Depends(current)):
    name = Path(file.filename).name
    if not name.lower().endswith(".pdf"):
        raise ValueError("Only PDF")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / name
        path.write_bytes(file.file.read())
        chunks = noah.ingest(path, uid, kind)
    return {"id": db.add_document(uid, name, kind), "chunks": chunks}

@app.get("/documents")
def documents(uid: int = Depends(current)):
    return db.list_documents(uid)

@app.post("/chat")
def chat(c: Chat, uid: int = Depends(current)):
    sid = c.session_id or db.create_session(uid)
    past = db.history(uid, sid)
    db.add_message(uid, sid, "user", c.message)
    res = noah.generate(noah.Answer, f"History: {past}\nAnswer: {c.message}",
                        noah.context(uid, c.message, required=False))
    db.add_message(uid, sid, "assistant", res["answer"])
    return {"session_id": sid, **res}


@app.post("/flashcards")
def flashcards(s: Study, uid: int = Depends(current)):
    res = noah.generate(noah.Cards, f"Make {s.count} {s.level} flashcards on {s.topic or 'the material'}.",
                        noah.context(uid, s.topic))
    return [{"id": db.add_question(uid, "flashcard", s.level, c["question"], c["answer"],
                                   topic=s.topic or None), **c} for c in res["items"]]

@app.post("/quiz")
def quiz(s: Study, uid: int = Depends(current)):
    task = (f"Make {s.count} {s.level} MCQs on {s.topic or 'the material'}, 4 options each; answer must "
            f"exactly match one option. Weak topics: {db.weak_topics(uid)}")
    res = noah.generate(noah.Quiz, task, noah.context(uid, s.topic))
    return [{"id": db.add_question(uid, "mcq", s.level, q["question"], q["answer"], q["options"],
                                   q["explanation"], s.topic or None),
             "question": q["question"], "options": q["options"]}
            for q in res["items"] if q["answer"] in q["options"]]

@app.post("/viva")
def viva(s: Study, uid: int = Depends(current)):
    res = noah.generate(noah.Viva, f"Ask one {s.level} viva question on {s.topic or 'the material'}.",
                        noah.context(uid, s.topic))
    qid = db.add_question(uid, "viva", s.level, res["question"], res["ideal_answer"], topic=s.topic or None)
    return {"id": qid, "question": res["question"]}

@app.post("/answer")
def answer(r: Reply, uid: int = Depends(current)):
    q = db.run("SELECT * FROM questions WHERE id=%s AND user_id=%s", (r.question_id, uid), one=True)
    if not q:
        raise PermissionError("Question not found")
    if q["type"] == "mcq":
        res = {"score": 10 if r.answer.strip() == q["answer"] else 0,
               "feedback": q["explanation"], "correct": q["answer"]}
    else:
        res = noah.generate(noah.Grade, f"Grade out of 10.\nQuestion: {q['question']}\n"
                            f"Student: {r.answer}", q["answer"])
        res["score"] = max(0, min(10, res["score"]))
    db.add_attempt(uid, q["id"], r.answer, res["score"], res["feedback"])
    return res


@app.post("/plan")
def make_plan(p: PlanReq, uid: int = Depends(current)):
    today = date.today()
    if p.exam_date <= today:
        raise ValueError("Exam date must be in the future")
    res = noah.generate(noah.Plan, f"Plan study from {today} to {p.exam_date}, {p.hours} h/day, with "
                        f"revision days, max 14 tasks, dates YYYY-MM-DD. Weak: {db.weak_topics(uid)}",
                        noah.context(uid, ""))
    for t in res["items"]:
        if today <= date.fromisoformat(t["due_date"]) <= p.exam_date:
            db.add_task(uid, t["task"], t["due_date"], f"{t['due_date']} 18:00+05:30")
    return db.list_tasks(uid)

@app.get("/plan")
def plan(uid: int = Depends(current)):
    return db.list_tasks(uid)

@app.post("/plan/{task_id}/done")
def done(task_id: int, uid: int = Depends(current)):
    if not db.complete_task(uid, task_id):
        raise PermissionError("Task not found")
    return {"done": True}

@app.get("/plan.ics")
def calendar(uid: int = Depends(current)):
    out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Noah//EN"]
    for t in db.list_tasks(uid):
        text = " ".join(t["task"].split()).replace(",", "\\,").replace(";", "\\;")
        out += ["BEGIN:VEVENT", f"UID:{t['id']}@noah", f"DTSTAMP:{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}",
                f"DTSTART:{t['due_date']:%Y%m%d}T123000Z", "DURATION:PT1H", f"SUMMARY:{text}",
                "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Study", "TRIGGER:-PT15M",
                "END:VALARM", "END:VEVENT"]
    return Response("\r\n".join(out + ["END:VCALENDAR"]), media_type="text/calendar")

@app.post("/notes")
def make_notes(s: Study, uid: int = Depends(current)):
    res = noah.generate(noah.Notes, f"Detailed notes on {s.topic or 'the material'}; flow = short steps "
                        "for processes else empty; source = file and page.", noah.context(uid, s.topic))
    db.add_note(uid, res["title"], res)
    return res

@app.get("/notes")
def notes(uid: int = Depends(current)):
    return db.list_notes(uid)

@app.get("/search")
def search(q: str, uid: int = Depends(current)):
    return noah.web_search(q)


import groq
from pypdf.errors import PyPdfError

@app.exception_handler(PyPdfError)
def bad_pdf(_, e):
    return JSONResponse({"detail": "PDF is damaged or unreadable"}, 400)

@app.exception_handler(groq.RateLimitError)
def busy(_, e):
    return JSONResponse({"detail": "AI limit reached, try again shortly"}, 429)

@app.middleware("http")
async def size_limit(request, call_next):
    if int(request.headers.get("content-length", 0)) > 10_000_000:
        return JSONResponse({"detail": "File too large (max 10 MB)"}, 413)
    return await call_next(request)
