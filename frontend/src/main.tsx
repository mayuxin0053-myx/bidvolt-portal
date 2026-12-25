import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/prototype-base.css';
import './styles/prototype-pages.css';
import './styles/prototype-dynamic.css';
import './styles/prototype-overrides.css';
import './styles/ended-action-disabled.css';
import './styles/home-immersive.css';
import './styles/notices-hall.css';
import './styles/notice-detail.css';
import './styles/product-flagship.css';
import './styles/download-extract.css';
import './styles/support-center.css';
import './styles/workbench-portal.css';
import './styles/modals-polish.css';
import './styles/apple-motion.css';
// 必须在加载原稿 viewer 引擎前先执行静态资源映射模块
import './lib/prototypeAssets';
import './lib/prototypeViewer.js';
import './lib/glbRenderer';

import App from './App';

ReactDOM.createRoot(document.getElementById('copilot-app')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
