const API = "https://zenith-w03q.onrender.com";
fetch(API+"/docs",{mode:"no-cors"}).catch(()=>{});   // wakes the free server
const store = {get:k=>{try{return localStorage.getItem(k)}catch{return null}}, set:(k,v)=>{try{v==null?localStorage.removeItem(k):localStorage.setItem(k,v)}catch{}}};
let token = store.get("token"), tab = "Chat", state = {chat:[]};

function h(tag, props={}, ...kids){
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
const $ = id => document.getElementById(id);
function toast(t){ $("toast").textContent=t; $("toast").hidden=false; clearTimeout(toast.t); toast.t=setTimeout(()=>$("toast").hidden=true,4000); }

async function api(path, body, raw){
  const headers = token ? {Authorization:"Bearer "+token} : {};
  const opt = {headers};
  if(body instanceof FormData){opt.method="POST";opt.body=body}
  else if(body){opt.method="POST";headers["Content-Type"]="application/json";opt.body=JSON.stringify(body)}
  const r = await fetch(API+path, opt);
  if(!r.ok){
    const e = await r.json().catch(()=>({}));
    if(r.status===401 && token) logout();
    throw new Error(typeof e.detail==="string" ? e.detail : "Request failed ("+r.status+"). Check what you entered.");
  }
  return raw ? r.blob() : r.json();
}
async function run(btn, fn){
  if(btn) btn.disabled=true;
  try{ await fn() }catch(e){ toast(e.message) }
  if(btn) btn.disabled=false;
}
const button = (text, fn, cls="") => h("button",{type:"button",textContent:text,className:cls,onclick:e=>run(e.target,fn)});
const input = (placeholder, type="text", extra={}) => h("input",{placeholder,type,className:"grow",ariaLabel:placeholder,...extra});
const panel = (...kids) => h("section",{className:"glass"},...kids);

function theme(t){ document.documentElement.dataset.theme=t; store.set("theme",t); }
theme(store.get("theme") || (matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"));
function logout(){ token=null; state={chat:[]}; store.set("token",null); render(); }

function authView(){
  const name=input("Name (for signup)"), email=input("Email","email"), pass=input("Password (6+ characters)","password");
  const go = path => async()=>{
    const r = await api("/auth/"+path,{name:name.value,email:email.value.trim(),password:pass.value});
    token=r.token; store.set("token",token); render();
  };
  return panel(h("h2",{textContent:"Meet Noah, your guide who knows your notes"}),
    h("div",{className:"row"},name), h("div",{className:"row"},email), h("div",{className:"row"},pass),
    h("div",{className:"row"},button("Log in",go("login"),"pri"),button("Create account",go("signup"))));
}

function controls(label, fn, count=true){
  const topic=input("Topic (optional)"), level=h("select",{ariaLabel:"Level"},["Easy","Medium","Hard"].map(l=>h("option",{textContent:l}))),
    n=h("select",{ariaLabel:"How many"},[3,5,10].map(v=>h("option",{textContent:v})));
  return h("div",{className:"row noprint"},topic,level,count&&n,
    button(label,async()=>{ await fn({topic:topic.value,level:level.value,count:+n.value}); },"pri"));
}

function grade(id, answer, out){
  return async()=>{
    const r = await api("/answer",{question_id:id,answer:answer()});
    out.replaceChildren(h("p",{},h("b",{textContent:"Score "+r.score+"/10. "}),r.feedback||""),
      r.correct?h("p",{textContent:"Correct answer: "+r.correct}):"", r.follow_up?h("p",{textContent:"Next, think about: "+r.follow_up}):"");
  };
}

const views = {
  Chat(){
    const log=h("div",{},state.chat.map(([me,t])=>h("div",{className:"msg"+(me?" me":""),textContent:t})));
    const q=input("Ask Noah anything from your notes");
    const send=button("Send",async()=>{
      const message=q.value.trim(); if(!message) return;
      const r=await api("/chat",{message,session_id:state.sid||null});
      state.sid=r.session_id; state.chat.push([true,message],[false,r.answer]); show();
    },"pri");
    q.onkeydown=e=>{if(e.key==="Enter" && !send.disabled) send.click()};
    return panel(log,h("div",{className:"row"},q,send));
  },
  async Library(){
    const file=h("input",{type:"file",accept:".pdf",multiple:true,ariaLabel:"PDF files"}),
      kind=h("select",{ariaLabel:"Type"},["notes","past-test","exam"].map(k=>h("option",{textContent:k})));
    const up=button("Upload",async()=>{
      if(!file.files.length) return toast("Choose a PDF first");
      for(const f of file.files){ const d=new FormData(); d.append("file",f); d.append("kind",kind.value); await api("/documents",d); }
      toast("Uploaded"); show();
    },"pri");
    const docs=await api("/documents");
    return panel(h("div",{className:"row"},file,kind,up),
      docs.length?h("ul",{},docs.map(d=>h("li",{},d.filename+" ",h("span",{className:"mute",textContent:d.kind})))):h("p",{textContent:"Upload a PDF to start studying."}));
  },
  Cards(){
    const list=h("div");
    const draw=()=>list.replaceChildren(...(state.cards||[]).map(c=>{
      let back=false;
      const b=h("button",{className:"card glass",textContent:c.question});
      b.onclick=()=>{back=!back;b.textContent=back?c.answer:c.question};
      return b;
    }));
    draw();
    return panel(controls("Make flashcards",async p=>{state.cards=await api("/flashcards",p);draw()}),h("p",{className:"mute",textContent:"Tap a card to flip it."}),list);
  },
  Quiz(){
    const list=h("div");
    const draw=()=>list.replaceChildren(...(state.quiz||[]).map((q,i)=>{
      const out=h("div"), box=h("div",{className:"glass"},h("b",{textContent:(i+1)+". "+q.question}));
      const opts=q.options.map(o=>{
        const b=h("button",{className:"opt",textContent:o});
        b.onclick=()=>run(null,async()=>{
          opts.forEach(x=>x.disabled=true); b.classList.add("pri");
          try{await grade(q.id,()=>o,out)()}catch(e){opts.forEach(x=>x.disabled=false);b.classList.remove("pri");throw e}
        });
        return b;
      });
      box.append(...opts,out); return box;
    }));
    draw();
    return panel(controls("Start quiz",async p=>{state.quiz=await api("/quiz",p);draw()}),list);
  },
  Viva(){
    const area=h("div");
    const draw=()=>{
      if(!state.viva) return area.replaceChildren(h("p",{textContent:"Noah asks, you answer in your own words."}));
      const a=h("textarea",{rows:4,ariaLabel:"Your answer",placeholder:"Your answer"}), out=h("div");
      area.replaceChildren(h("h3",{textContent:state.viva.question}),a,button("Check answer",async()=>{
        if(!a.value.trim()) return toast("Write an answer first");
        await grade(state.viva.id,()=>a.value,out)();
      },"pri"),out);
    };
    draw();
    return panel(controls("Ask me a question",async p=>{state.viva=await api("/viva",p);draw()},false),area);
  },
  async Planner(){
    const date=h("input",{type:"date",ariaLabel:"Exam date"}), hrs=h("input",{type:"number",min:1,max:10,value:2,ariaLabel:"Hours per day"});
    const make=button("Make study plan",async()=>{
      if(!date.value) return toast("Pick your exam date");
      await api("/plan",{exam_date:date.value,hours:+hrs.value}); show();
    },"pri");
    const cal=button("Download calendar reminders",async()=>{
      const url=URL.createObjectURL(await api("/plan.ics",null,true));
      h("a",{href:url,download:"noah_plan.ics"}).click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    const tasks=await api("/plan"), done=tasks.filter(t=>t.done).length;
    return panel(h("div",{className:"row"},"Exam on",date,"Hours a day",hrs,make),
      tasks.length?h("p",{},`${done} of ${tasks.length} done `,h("progress",{max:tasks.length,value:done})):h("p",{textContent:"Pick an exam date to get your plan."}),
      tasks.map(t=>h("div",{className:"row"},h("span",{className:"grow"},h("b",{textContent:t.due_date+" "}),t.task),
        t.done?"Done ✓":button("Mark done",async()=>{await api(`/plan/${t.id}/done`,{});show()}))),
      tasks.length?cal:null);
  },
  async Notes(){
    const body=h("div");
    const open=n=>{
      const id=i=>"s"+i;
      body.replaceChildren(h("h2",{textContent:n.title}),
        h("ol",{},n.sections.map((s,i)=>h("li",{},h("a",{href:"#"+id(i),textContent:s.title})))),
        ...n.sections.map((s,i)=>h("article",{},h("h3",{id:id(i),textContent:s.title}),h("ul",{},s.points.map(p=>h("li",{textContent:p}))),
          h("div",{className:"flow"},s.flow.map(f=>h("div",{textContent:f}))),h("p",{className:"mute",textContent:"Source: "+s.source}))),
        h("button",{className:"noprint",textContent:"Print or save as PDF",onclick:()=>print()}));
    };
    const saved=await api("/notes");
    if(saved.length) open(saved[0].content);
    return panel(controls("Make notes",async p=>{open(await api("/notes",p))},false),
      h("div",{className:"row noprint"},saved.slice(0,8).map(n=>button(n.title,async()=>open(n.content)))),body);
  },
  Sources(){
    const q=input("What do you want to learn?"), list=h("ul");
    return panel(h("div",{className:"row"},q,button("Find sources",async()=>{
      if(!q.value.trim()) return;
      const r=await api("/search?q="+encodeURIComponent(q.value));
      list.replaceChildren(...(r.length?r.filter(x=>/^https?:/.test(x.url)).map(x=>h("li",{},h("a",{href:x.url,target:"_blank",rel:"noopener",textContent:x.title}))):[h("li",{textContent:"No results. Try other words."})]));
    },"pri"),button("Find videos",async()=>{
      window.open("https://www.youtube.com/results?search_query="+encodeURIComponent(q.value),"_blank","noopener");
    })),list);
  }
};

let turn=0;
async function show(){
  const mine=++turn, holder=$("view");
  document.querySelectorAll("nav button").forEach(b=>b.ariaCurrent=String(b.textContent===tab));
  holder.replaceChildren(panel("Loading…"));
  try{ const v=await views[tab](); if(mine===turn) holder.replaceChildren(v) }
  catch(e){ if(mine===turn) holder.replaceChildren(panel(e.message+" Check that the server is running.",button("Try again",async()=>show()))) }
}
function render(){
  $("tools").replaceChildren(button("Light / dark",async()=>theme(document.documentElement.dataset.theme==="dark"?"light":"dark")),
    ...(token?[button("Log out",async()=>logout())]:[]));
  if(!token) return $("app").replaceChildren(authView());
  $("app").replaceChildren(h("nav",{className:"glass"},Object.keys(views).map(k=>h("button",{textContent:k,onclick:()=>{tab=k;show()}}))),h("div",{id:"view"}));
  show();
}

// ---------- landing page ----------
const signIn = authView;
authView = () => {
  const link = (text, id, cls="") => h("a",{href:"#"+id,textContent:text,className:cls});
  const cards = list => h("div",{className:"grid"},list.map(([t,d])=>h("div",{className:"glass"},h("h3",{textContent:t}),h("p",{className:"mute",textContent:d}))));
  const title = (small, big, id) => [h("h2",{id,textContent:big}),h("div",{className:"eyebrow",textContent:small})].reverse();
  const mascot = h("img",{src:"noah.png",alt:"Noah"});
  mascot.onerror = () => mascot.remove();
  return h("div",{},
    h("div",{className:"links"},link("How it works","how"),link("Features","features"),link("Sign in","start")),
    h("section",{className:"hero"},mascot,
      h("div",{className:"eyebrow",textContent:"Learn it. Test it. Remember it."}),
      h("h2",{},"Learn from your notes.",h("span",{textContent:"Remember by testing."})),
      h("p",{textContent:"Meet Noah, your AI study guide. Upload your PDFs and turn them into lessons, quizzes, viva practice and a study plan."}),
      h("div",{className:"row"},link("Meet Noah →","start","btn pri"),link("Explore how it works","how","btn"))),
    h("section",{},title("How it works","Three steps. One place.","how"),
      cards([["1. Upload","Add notes, past tests and exam papers as PDFs."],["2. Practise","Chat, flip flashcards, take quizzes and answer viva questions."],["3. Revise","Get a plan up to your exam date with calendar reminders."]])),
    h("section",{},title("Features","Everything works together.","features"),
      cards([["Ask Noah","Answers grounded in your own material."],["Quiz and viva","Three levels, with feedback on every answer."],["Smart notes","Key points, flowcharts and source pages, ready to print."],["Sources","Web links and video search when you want more."]])),
    h("section",{},title("See it in action","Ask, answer, improve.","demo"),
      h("div",{className:"glass"},h("p",{className:"eyebrow",textContent:"Example session"}),
        h("div",{className:"msg me",textContent:"What happens in the compression stroke?"}),
        h("div",{className:"msg",textContent:"Both valves stay closed while the piston moves up, squeezing the charge. Want a quick quiz on it?"}))),
    h("section",{},title("The study loop","From reading to remembering.","loop"),
      h("div",{className:"loop"},["Upload","Understand","Ask","Practise","Explain","Revise"].map((t,i)=>h("div",{className:"glass"},h("b",{textContent:"0"+(i+1)}),h("span",{textContent:t}))))),
    h("section",{},title("FAQ","Questions, answered.","faq"),
      [["Who is Noah?","Noah is your AI study guide inside Zenith."],["What can I upload?","Text-based PDFs up to 10 MB: notes, past tests and exam papers. Scanned photos do not work yet."],["Can the AI be wrong?","Yes. Noah checks each answer a second time, but verify important facts with your book."],["Why is the first request slow?","The free server sleeps when idle and can take about a minute to wake up."]]
        .map(([q,a])=>h("details",{className:"glass"},h("summary",{textContent:q}),h("p",{className:"mute",textContent:a})))),
    h("div",{id:"start"},signIn()),
    h("footer",{className:"mute",textContent:"ZENITH · Learn it. Test it. Remember it."}));
};
render();
