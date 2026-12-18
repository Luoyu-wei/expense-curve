# 消费账本（云端版）

固定网址：<https://luoyu-wei.github.io/expense-curve/>

- 前端：GitHub Pages（本仓库根目录）
- 登录 / 数据库：Supabase
- 每个账号独立账本，RLS 隔离
- CSV / JSON 导入导出在浏览器端完成
- 每天由 GitHub Actions 调用 `keepalive` RPC，避免 Supabase 免费项目因 7 天无活动被暂停

更新方式：修改本仓库根目录的 `index.html` / `style.css` / `app.js` / `config.js` 后推送到 `main`，GitHub Pages 会自动重新构建。
