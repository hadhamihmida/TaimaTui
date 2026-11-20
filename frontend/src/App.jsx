import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import { Navbar } from './components/Navbar.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { RegisterPage } from './pages/RegisterPage.jsx';
import { ForgotPasswordPage, ResetPasswordPage } from './pages/ForgotPasswordPage.jsx';
import { OnboardingAcceptPage } from './pages/OnboardingAcceptPage.jsx';
import { VendorDashboardPage } from './pages/VendorDashboardPage.jsx';
import { RequesterDashboardPage } from './pages/RequesterDashboardPage.jsx';
import { AdminPage } from './pages/AdminPage.jsx';
import { AgentQueuePage } from './pages/AgentQueuePage.jsx';
import { AgentReviewPage } from './pages/AgentReviewPage.jsx';
import { ManagerDashboardPage } from './pages/ManagerDashboardPage.jsx';
import { ManagerDecisionPage } from './pages/ManagerDecisionPage.jsx';
import { NotFoundPage, ForbiddenPage } from './pages/NotFoundPage.jsx';

function ProtectedRoute({ children, allowedRoles }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="fullscreen-loading">
        <span className="spinner spinner-lg" aria-hidden="true" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const role = (user.role || '').toLowerCase();
  if (allowedRoles && !allowedRoles.includes(role)) {
    return <Navigate to="/403" replace />;
  }

  return children;
}

function MainLayout({ children }) {
  return (
    <div className="app-shell">
      <Navbar />
      <div className="app-body">
        <Sidebar />
        <main className="main-viewport">
          <div className="content-container">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();

  return (
    <Routes>
      {/* Routes Publiques */}
      <Route
        path="/"
        element={
          loading ? (
            <div className="fullscreen-loading"><span className="spinner spinner-lg" /></div>
          ) : user ? (
            user.role === 'vendor' ? (
              <Navigate to="/vendor" replace />
            ) : user.role === 'admin' ? (
              <Navigate to="/admin" replace />
            ) : user.role === 'agent' ? (
              <Navigate to="/agent" replace />
            ) : user.role === 'manager' ? (
              <Navigate to="/manager" replace />
            ) : (
              <Navigate to="/requester" replace />
            )
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />

      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/onboarding/accept" element={<OnboardingAcceptPage />} />

      {/* Espace Vendor (M2) */}
      <Route
        path="/vendor"
        element={
          <ProtectedRoute allowedRoles={['vendor']}>
            <MainLayout>
              <VendorDashboardPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />

      {/* Espace Requester (M3) */}
      <Route
        path="/requester"
        element={
          <ProtectedRoute allowedRoles={['requester']}>
            <MainLayout>
              <RequesterDashboardPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />

      {/* Espace Agent Master Data (M4) */}
      <Route
        path="/agent"
        element={
          <ProtectedRoute allowedRoles={['agent']}>
            <MainLayout>
              <AgentQueuePage />
            </MainLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/agent/requests/:id"
        element={
          <ProtectedRoute allowedRoles={['agent']}>
            <MainLayout>
              <AgentReviewPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />

      {/* Espace Manager (M9) */}
      <Route
        path="/manager"
        element={
          <ProtectedRoute allowedRoles={['manager']}>
            <MainLayout>
              <ManagerDashboardPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />
      <Route
        path="/manager/requests/:id"
        element={
          <ProtectedRoute allowedRoles={['manager']}>
            <MainLayout>
              <ManagerDecisionPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />

      {/* Support Admin */}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRoles={['admin']}>
            <MainLayout>
              <AdminPage />
            </MainLayout>
          </ProtectedRoute>
        }
      />

      {/* Erreurs */}
      <Route path="/403" element={<ForbiddenPage />} />
      <Route path="/404" element={<NotFoundPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
