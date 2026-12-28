import { useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './stores/AuthProvider'
import { Toaster } from 'sonner'
import LoginPage from './pages/LoginPage'
import LoginCallbackPage from './pages/LoginCallbackPage'
import AuthProvidersPage from './pages/AuthProvidersPage'
import SecurityPage from './pages/SecurityPage'
import ChangePasswordPage from './pages/ChangePasswordPage'
import ModelConfigPage from './pages/ModelConfigPage'
import BaseImagePage from './pages/BaseImagePage'
import CloudContainersPage from './pages/CloudContainersPage'
import CloudWorkloadsPage from './pages/CloudWorkloadsPage'
import CloudHostSpecsPage from './pages/CloudHostSpecsPage'
import BillingPage from './pages/BillingPage'
import ReconciliationPage from './pages/ReconciliationPage'
import TenantsPage from './pages/TenantsPage'
import TenantDetailPage from './pages/TenantDetailPage'
import HarnessConfigsPage from './pages/HarnessConfigsPage'
import AdminLayout from './components/AdminLayout'
import ProtectedRoute from './components/ProtectedRoute'
import ViewportHeightSync from './components/ViewportHeightSync'
import { getBasePath } from './lib/base-path'
import { resolveTheme, subscribe } from './lib/theme'

const basename = getBasePath()

function App() {
  const [toasterTheme, setToasterTheme] = useState<'light' | 'dark'>(() => resolveTheme())

  useEffect(() => {
    return subscribe((theme) => {
      setToasterTheme(resolveTheme(theme))
    })
  }, [])

  return (
    <BrowserRouter basename={basename}>
      <AuthProvider>
        <Toaster position="top-right" theme={toasterTheme} />
        <ViewportHeightSync />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/login/callback" element={<LoginCallbackPage />} />
          <Route path="/change-password" element={<ChangePasswordPage />} />
          <Route element={<ProtectedRoute />}>
            <Route element={<AdminLayout />}>
              <Route index element={<Navigate to="/models" replace />} />
              <Route path="models" element={<ModelConfigPage />} />
              <Route path="base-images" element={<BaseImagePage />} />
              <Route path="cloud-containers" element={<CloudContainersPage />} />
              <Route path="cloud-workloads" element={<CloudWorkloadsPage />} />
              <Route path="cloud-host-specs" element={<CloudHostSpecsPage />} />
              <Route path="harness-configs" element={<HarnessConfigsPage />} />
              <Route path="tenants" element={<TenantsPage />} />
              <Route path="tenants/:id" element={<TenantDetailPage />} />
              <Route path="billing" element={<BillingPage />} />
              <Route path="reconciliation" element={<ReconciliationPage />} />
              <Route path="auth-providers" element={<AuthProvidersPage />} />
              <Route path="settings/security" element={<SecurityPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/models" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
