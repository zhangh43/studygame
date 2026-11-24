"use client";
import { useState } from "react";
export function ProjectFrame({ src,title }: { projectId:string;src:string;title:string }) {
  const [loading,setLoading]=useState(true);
  return <div className="isolated-project-frame">
    {loading&&<div className="project-loading" role="status">Starting isolated app / 正在启动独立应用…</div>}
    <iframe key={src} src={src} title={title} onLoad={()=>setLoading(false)} referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" />
  </div>;
}
