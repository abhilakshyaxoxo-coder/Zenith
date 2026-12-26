import hashlib, hmac, os
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


def run(sql, params=(), one=False):
    with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as conn:
        cur = conn.execute(sql, params)
        if cur.description is None:
            return None
        return cur.fetchone() if one else cur.fetchall()

def _hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1).hex()

def create_user(name, email, password):
    salt = os.urandom(16)
    return run("INSERT INTO users (name,email,password_hash) VALUES (%s,%s,%s) RETURNING id",
               (name, email.lower(), f"{salt.hex()}:{_hash(password, salt)}"), one=True)["id"]

def login(email, password):
    u = run("SELECT * FROM users WHERE email=%s", (email.lower(),), one=True)
    if not u:
        return None
    salt, saved = u["password_hash"].split(":")
    return u["id"] if hmac.compare_digest(saved, _hash(password, bytes.fromhex(salt))) else None

def add_document(user_id, filename, kind="notes"):
    return run("""INSERT INTO documents (user_id,filename,kind) VALUES (%s,%s,%s)
                  ON CONFLICT (user_id,filename) DO UPDATE SET kind=EXCLUDED.kind
                  RETURNING id""", (user_id, filename, kind), one=True)["id"]

def list_documents(user_id):
    return run("SELECT * FROM documents WHERE user_id=%s ORDER BY id", (user_id,))

def create_session(user_id, mode="chat", topic=None, level="Easy"):
    return run("INSERT INTO sessions (user_id,mode,topic,level) VALUES (%s,%s,%s,%s) RETURNING id",
               (user_id, mode, topic, level), one=True)["id"]

def add_message(user_id, session_id, role, content):
    row = run("""INSERT INTO messages (session_id,role,content)
                 SELECT id, %s::text, %s::text FROM sessions WHERE id=%s AND user_id=%s
                 RETURNING id""", (role, content, session_id, user_id), one=True)
    if not row:
        raise PermissionError("Session not found")
    return row["id"]

def history(user_id, session_id, limit=6):
    rows = run("""SELECT m.role, m.content FROM messages m JOIN sessions s ON s.id=m.session_id
                  WHERE s.id=%s AND s.user_id=%s ORDER BY m.id DESC LIMIT %s""",
               (session_id, user_id, limit))
    return rows[::-1]

def add_question(user_id, qtype, level, question, answer=None,
                 options=None, explanation=None, topic=None):
    return run("""INSERT INTO questions
                  (user_id,type,level,topic,question,options,answer,explanation)
                  VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
               (user_id, qtype, level, topic, question,
                Jsonb(options) if options else None, answer, explanation), one=True)["id"]

def add_attempt(user_id, question_id, user_answer, score, feedback=""):
    row = run("""INSERT INTO attempts (question_id,user_answer,score,feedback)
                 SELECT id, %s::text, %s::numeric, %s::text FROM questions
                 WHERE id=%s AND user_id=%s RETURNING id""",
              (user_answer, score, feedback, question_id, user_id), one=True)
    if not row:
        raise PermissionError("Question not found")
    return row["id"]

def weak_topics(user_id):
    rows = run("""SELECT q.topic FROM attempts a JOIN questions q ON q.id=a.question_id
                  WHERE q.user_id=%s AND q.topic IS NOT NULL
                  GROUP BY q.topic HAVING AVG(a.score) < 5""", (user_id,))
    return [r["topic"] for r in rows]

def add_task(user_id, task, due_date, remind_at=None):
    return run("""INSERT INTO study_tasks (user_id,task,due_date,remind_at)
                  VALUES (%s,%s,%s,%s) RETURNING id""",
               (user_id, task, due_date, remind_at), one=True)["id"]

def list_tasks(user_id):
    return run("SELECT * FROM study_tasks WHERE user_id=%s ORDER BY due_date", (user_id,))

def complete_task(user_id, task_id):
    return run("UPDATE study_tasks SET done=true WHERE id=%s AND user_id=%s RETURNING id",
               (task_id, user_id), one=True) is not None

def add_note(user_id, title, content):
    return run("INSERT INTO notes (user_id,title,content) VALUES (%s,%s,%s) RETURNING id",
               (user_id, title, Jsonb(content)), one=True)["id"]

def list_notes(user_id):
    return run("SELECT * FROM notes WHERE user_id=%s ORDER BY id DESC", (user_id,))
