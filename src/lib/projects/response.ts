export function projectErrorResponse(message: string, status = 503) {
  const escaped = message.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font:16px system-ui;padding:32px;color:#273b33;background:#f8f9f6"><h2>Project unavailable / 项目暂时无法打开</h2><pre style="white-space:pre-wrap">${escaped}</pre><p>Return to My project and retry. / 请返回“我的项目”重试。</p></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'", "X-Content-Type-Options": "nosniff" } });
}

export function projectPendingResponse() {
  return new Response(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="4"><title>正在生成应用 / Building your app</title></head><body style="font:16px system-ui;padding:32px;color:#273b33;background:#f8f9f6"><h2>正在生成应用 / Building your app</h2><p>后台任务仍在进行，这不是生成失败。完成后预览会自动打开，请勿重复提交。</p><p>Your task is still running. This page will refresh automatically when the app is ready.</p></body></html>`,{status:202,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Retry-After':'4','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",'X-Content-Type-Options':'nosniff'}});
}
