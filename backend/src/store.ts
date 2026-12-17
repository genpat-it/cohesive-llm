import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Project,Session,StudioEvent,Message } from '../../shared/types.ts';
const now=()=>new Date().toISOString();
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
function hashWithSalt(password:string){
  const salt=randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password,salt,64).toString('hex')}`;
}
export function passwordHash(password:string){
  if(password.length<12)throw new Error('Use a password of at least 12 characters');
  return hashWithSalt(password);
}
export function passwordMatches(password:string,stored:string){try{const[salt,key]=stored.split(':');const a=scryptSync(password,salt,64),b=Buffer.from(key,'hex');return a.length===b.length&&timingSafeEqual(a,b);}catch{return false;} }
export class Store {
  db:DatabaseSync;
  constructor(path:string){mkdirSync(dirname(path),{recursive:true});this.db=new DatabaseSync(path);this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth(token TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id),csrf TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,projectId TEXT NOT NULL REFERENCES projects(id),title TEXT NOT NULL,createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES sessions(id),role TEXT NOT NULL,text TEXT NOT NULL,createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES sessions(id),kind TEXT NOT NULL,data TEXT NOT NULL,createdAt TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_session_kind ON events(sessionId,kind,id);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES sessions(id),kind TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS artifacts(projectId TEXT NOT NULL REFERENCES projects(id),kind TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(projectId,kind));`);
  }
  openAccountMode(demo:boolean){
    this.db.exec('CREATE TABLE IF NOT EXISTS instance_mode(demo INTEGER NOT NULL CHECK(demo=1));');
    const wasDemo = !!this.db.prepare('SELECT demo FROM instance_mode').get();
    if(wasDemo && !demo)throw new Error('This database belongs to the local demo. Set IZS_RUNTIME to a separate directory.');
    if(demo){
      this.db.exec('BEGIN IMMEDIATE');
      try{
        if(!this.db.prepare('SELECT demo FROM instance_mode').get()){
          if(this.db.prepare('SELECT id FROM users LIMIT 1').get())throw new Error('The local demo needs its own database.');
          this.db.exec('INSERT INTO instance_mode VALUES(1);');
          this.db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(randomUUID(),'admin',hashWithSalt('admin'),now());
        }
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
    }
  }
  close(){this.db.close();}
  addUser(username:string,password:string){if(!/^[a-zA-Z0-9_.@-]{3,100}$/.test(username))throw new Error('Invalid username');const id=randomUUID();this.db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(id,username,passwordHash(password),now());return id;}
  login(username:string,password:string){const row=this.db.prepare('SELECT * FROM users WHERE username=?').get(username) as any;const hash=row?.password??'0'.repeat(32)+':'+ '0'.repeat(128);if(!passwordMatches(password,hash)||!row)return null;const token=randomBytes(32).toString('base64url'),csrf=randomBytes(24).toString('base64url');this.db.prepare('INSERT INTO auth VALUES(?,?,?,?)').run(digest(token),row.id,csrf,Date.now()+7*86400000);return{token,csrf,user:{id:row.id,username:row.username}};}
  authenticate(token:string){return this.db.prepare('SELECT users.id,users.username,auth.csrf FROM auth JOIN users ON users.id=auth.userId WHERE auth.token=? AND auth.expires>?').get(digest(token),Date.now()) as {id:string;username:string;csrf:string}|undefined;}
  logout(token:string){this.db.prepare('DELETE FROM auth WHERE token=?').run(digest(token));}
  projects(userId:string){return this.db.prepare('SELECT id,name,createdAt,updatedAt FROM projects WHERE userId=? ORDER BY updatedAt DESC').all(userId) as unknown as Project[];}
  project(userId:string,id:string){return this.db.prepare('SELECT id,name,createdAt,updatedAt FROM projects WHERE userId=? AND id=?').get(userId,id) as Project|undefined;}
  addProject(userId:string,name:string){const p={id:randomUUID(),name:name.trim().slice(0,100)||'Untitled workflow',createdAt:now(),updatedAt:now()};this.db.prepare('INSERT INTO projects VALUES(?,?,?,?,?)').run(p.id,userId,p.name,p.createdAt,p.updatedAt);return p;}
  touch(id:string){this.db.prepare('UPDATE projects SET updatedAt=? WHERE id=?').run(now(),id);}
  sessions(projectId:string){return this.db.prepare('SELECT * FROM sessions WHERE projectId=? ORDER BY createdAt DESC').all(projectId) as unknown as Session[];}
  session(userId:string,id:string){return this.db.prepare('SELECT sessions.* FROM sessions JOIN projects ON projects.id=sessions.projectId WHERE sessions.id=? AND projects.userId=?').get(id,userId) as Session|undefined;}
  addSession(projectId:string,title='New conversation'){const s={id:randomUUID(),projectId,title,createdAt:now()};this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(s.id,s.projectId,s.title,s.createdAt);return s;}
  messages(sessionId:string){return this.db.prepare('SELECT role,text,createdAt FROM messages WHERE sessionId=? ORDER BY id').all(sessionId) as unknown as Message[];}
  message(sessionId:string,role:'user'|'assistant',text:string){this.db.prepare('INSERT INTO messages(sessionId,role,text,createdAt) VALUES(?,?,?,?)').run(sessionId,role,text,now());}
  event(sessionId:string,kind:string,data:unknown):StudioEvent{const createdAt=now();const result=this.db.prepare('INSERT INTO events(sessionId,kind,data,createdAt) VALUES(?,?,?,?)').run(sessionId,kind,JSON.stringify(data),createdAt);return{id:Number(result.lastInsertRowid),sessionId,kind,data,createdAt};}
  events(sessionId:string,after=0){return(this.db.prepare('SELECT * FROM events WHERE sessionId=? AND id>? ORDER BY id LIMIT 2000').all(sessionId,after) as any[]).map(e=>({...e,data:JSON.parse(e.data)})) as StudioEvent[];}
  // The final controller check can reuse the native run without requesting
  // its instrumented observation again. Look up only that run in this project.
  observedCheck(projectId:string,sessionId:string,executionId:string){
    const row=this.db.prepare(`SELECT e.data FROM events e JOIN sessions s ON s.id=e.sessionId
      WHERE s.projectId=? AND e.sessionId=? AND e.kind='workflow_verification'
      AND json_extract(e.data,'$.execution.id')=? AND json_type(e.data,'$.observation')='object'
      ORDER BY e.id DESC LIMIT 1`).get(projectId,sessionId,executionId);
    return typeof row?.data==='string'?JSON.parse(row.data):undefined;
  }
  artifact(projectId:string,kind:string){const r=this.db.prepare('SELECT data FROM artifacts WHERE projectId=? AND kind=?').get(projectId,kind) as any;return r?JSON.parse(r.data):null;}
  saveArtifact(projectId:string,kind:string,data:unknown){this.db.prepare('INSERT INTO artifacts VALUES(?,?,?) ON CONFLICT(projectId,kind) DO UPDATE SET data=excluded.data').run(projectId,kind,JSON.stringify(data));}
  job(sessionId:string,kind:string,payload:unknown){const id=randomUUID();this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?)').run(id,sessionId,kind,'queued',JSON.stringify(payload),now());return id;}
  jobStatus(id:string,status:string){this.db.prepare('UPDATE jobs SET status=? WHERE id=?').run(status,id);}
}
