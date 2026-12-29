import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom'
import { AuthProvider } from './stores/AuthProvider'
import { ThemeProvider } from './contexts/ThemeContext'
import { Toaster } from 'sonner'
import LoginPage from './pages/LoginPage'
import LoginCallbackPage from './pages/LoginCallbackPage'
import IdentityChoicePage from './pages/IdentityChoicePage'
import MainLayout from './pages/MainLayout'
import SettingsPage from './pages/SettingsPage'
import SessionPage from './pages/SessionPage'
import WorkflowInstancePage from './pages/WorkflowInstancePage'
import WorkgroupPage from './pages/WorkgroupPage'
import KnowledgeBasePage from './pages/KnowledgeBasePage'
import HomePage from './pages/HomePage'
import BillingPage from './pages/BillingPage'
import WorkspacePage from './pages/WorkspacePage'
import TenantMembersPage from './pages/TenantMembersPage'
import ProtectedRoute from './components/ProtectedRoute'
import ViewportHeightSync from './components/ViewportHeightSync'
import { TooltipProvider } from './components/ui/tooltip'
import WorkflowsIndexPage from './pages/WorkflowsIndexPage'
import AutomationsPage from './pages/AutomationsPage'
import GitHubTrackerPage from './pages/GitHubTrackerPage'
import BotsPage from './pages/BotsPage'
import BotFormPage from './pages/BotFormPage'
import BotDetailPage from './pages/BotDetailPage'
import BotChatPage from './pages/BotChatPage'
import NeedsYouPage from './pages/NeedsYouPage'

const basename = (import.meta.env.BASE_URL || '/').replace(/\/$/, '')

function SessionPageRoute() {
  const location = useLocation();
  return <SessionPage key={location.pathname} />;
}

function App() {
  return (
    <BrowserRouter basename={basename}>
      <ThemeProvider>
        <AuthProvider>
          <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-background focus:px-4 focus:py-2 focus:text-primary focus:shadow-lg">
            跳到主要内容
          </a>
          <Toaster position="top-right" />
          <ViewportHeightSync />
          <TooltipProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/login/callback" element={<LoginCallbackPage />} />
            <Route path="/login/identity-choice" element={<IdentityChoicePage />} />
            <Route element={<ProtectedRoute />}>
              <Route element={<MainLayout />}>
                <Route index element={<HomePage />} />
                <Route path="sessions" element={<SessionPageRoute />} />
                <Route path="sessions/:id" element={<SessionPageRoute />} />
                <Route path="bots" element={<BotsPage />} />
                <Route path="bots/new" element={<BotFormPage />} />
                <Route path="bots/:id" element={<BotDetailPage />} />
                <Route path="bots/:id/edit" element={<BotFormPage />} />
                <Route path="bots/:id/chat" element={<BotChatPage />} />
                <Route path="workflows" element={<WorkflowsIndexPage />} />
                <Route path="workflows/automations" element={<AutomationsPage />} />
                <Route path="workflows/:id" element={<WorkflowInstancePage />} />
                <Route path="needs-you" element={<NeedsYouPage />} />
                <Route path="workgroups/:id" element={<WorkgroupPage />} />
                <Route path="knowledge-bases/:kbId/*" element={<KnowledgeBasePage />} />
                <Route path="github" element={<GitHubTrackerPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="billing" element={<BillingPage />} />
                <Route path="workspaces" element={<WorkspacePage />} />
                <Route path="tenants/:tenantId/members" element={<TenantMembersPage />} />
              </Route>
            </Route>
          </Routes>
          </TooltipProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  )
}

export default App
