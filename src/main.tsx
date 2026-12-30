import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import AdminDashboard from './AdminDashboard';
import App from './App';

const isAdminRoute =
  typeof window !== 'undefined' &&
  (window.location.pathname === '/admin' ||
    window.location.pathname.startsWith('/admin/'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isAdminRoute ? <AdminDashboard /> : <App />}</StrictMode>
);
