"use client";
import { useEffect,useState } from "react";
import { useI18n } from "@/components/I18nProvider";
export function ProjectSource({projectId}:{projectId:string}) {
 const {t}=useI18n();const[files,setFiles]=useState<Record<string,string>>({});const[selected,setSelected]=useState("backend/server.mjs");const[error,setError]=useState("");const[loaded,setLoaded]=useState(false);
 useEffect(()=>{let active=true;fetch(`/api/projects/${projectId}/source`,{cache:"no-store"}).then(async response=>{const value=await response.json();if(!response.ok)throw new Error(value.error);if(active){setFiles(value.files);setLoaded(true);}}).catch(error=>{if(active)setError(error.message);});return()=>{active=false;};},[projectId]);
 if(error)return <div className="project-source"><p className="form-error" role="alert">{error}</p></div>;
 if(!loaded)return <div className="project-source" role="status">{t("project.sourceLoading")}</div>;
 return <div className="project-source"><nav aria-label={t("project.source")}><strong>{t("project.source")}</strong>{Object.keys(files).sort().map(name=><button key={name} className={selected===name?"selected":""} onClick={()=>setSelected(name)}>{name}</button>)}</nav><section><div>{selected}</div><pre tabIndex={0}><code>{files[selected]??""}</code></pre></section></div>;
}
