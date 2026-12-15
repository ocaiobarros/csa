import { lazy, Suspense } from "react";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { LoadingScreen } from "@/components/LoadingScreen";
import { CookieConsent } from "@/components/CookieConsent";
import { Analytics } from "@/components/Analytics";
// PÚBLICAS EAGER: a landing e o login são as entradas mais comuns — ficam no bundle
// principal para pintar rápido. TODO o resto (app autenticado, que puxa Recharts/jsPDF,
// + páginas públicas menos-comuns) carrega SOB DEMANDA por rota → bundle inicial menor.
import LandingPage from "./pages/LandingPage";
import Login from "./pages/Login";
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const Privacidade = lazy(() => import("./pages/Privacidade"));
const Termos = lazy(() => import("./pages/Termos"));
const Register = lazy(() => import("./pages/Register"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Admin = lazy(() => import("./pages/Admin"));
const PaymentSuccess = lazy(() => import("./pages/PaymentSuccess"));
const Profile = lazy(() => import("./pages/Profile"));
const Tasks = lazy(() => import("./pages/Tasks"));
const Charges = lazy(() => import("./pages/Charges"));
const Cards = lazy(() => import("./pages/Cards"));
const Transactions = lazy(() => import("./pages/Transactions"));
const Review = lazy(() => import("./pages/Review"));
const Recurring = lazy(() => import("./pages/Recurring"));
const People = lazy(() => import("./pages/People"));
const Categories = lazy(() => import("./pages/Categories"));
const Budgets = lazy(() => import("./pages/Budgets"));
const Accounts = lazy(() => import("./pages/Accounts"));
const Reports = lazy(() => import("./pages/Reports"));
const Agenda = lazy(() => import("./pages/Agenda"));
const Notes = lazy(() => import("./pages/Notes"));
const Documents = lazy(() => import("./pages/Documents"));
const Integrations = lazy(() => import("./pages/Integrations"));
const PayPix = lazy(() => import("./pages/PayPix"));
const NotFound = lazy(() => import("./pages/NotFound"));

const queryClient = new QueryClient();

const App = () => (
  <ThemeProvider attribute="class" defaultTheme="light" enableSystem storageKey="csa-infra-theme">
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<LoadingScreen />}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<Login />} />
            <Route path="/esqueci-senha" element={<ForgotPassword />} />
            <Route path="/register" element={<Register />} />
            <Route path="/privacidade" element={<Privacidade />} />
            <Route path="/termos" element={<Termos />} />
            <Route path="/dashboard" element={<ProtectedRoute userOnly><Dashboard /></ProtectedRoute>} />
            <Route path="/transacoes" element={<ProtectedRoute userOnly><Transactions /></ProtectedRoute>} />
            <Route path="/revisao" element={<ProtectedRoute userOnly><Review /></ProtectedRoute>} />
            <Route path="/recorrencias" element={<ProtectedRoute userOnly><Recurring /></ProtectedRoute>} />
            <Route path="/pessoas" element={<ProtectedRoute userOnly><People /></ProtectedRoute>} />
            <Route path="/categorias" element={<ProtectedRoute userOnly><Categories /></ProtectedRoute>} />
            <Route path="/orcamentos" element={<ProtectedRoute userOnly><Budgets /></ProtectedRoute>} />
            <Route path="/contas" element={<ProtectedRoute userOnly><Accounts /></ProtectedRoute>} />
            <Route path="/relatorios" element={<ProtectedRoute userOnly><Reports /></ProtectedRoute>} />
            <Route path="/agenda" element={<ProtectedRoute userOnly><Agenda /></ProtectedRoute>} />
            <Route path="/notas" element={<ProtectedRoute userOnly><Notes /></ProtectedRoute>} />
            <Route path="/admin" element={<ProtectedRoute adminOnly><Admin /></ProtectedRoute>} />
            <Route path="/payment-success" element={<ProtectedRoute userOnly><PaymentSuccess /></ProtectedRoute>} />
            <Route path="/profile" element={<ProtectedRoute userOnly><Profile /></ProtectedRoute>} />
            <Route path="/tasks" element={<ProtectedRoute userOnly><Tasks /></ProtectedRoute>} />
            <Route path="/charges" element={<ProtectedRoute userOnly><Charges /></ProtectedRoute>} />
            <Route path="/cards" element={<ProtectedRoute userOnly><Cards /></ProtectedRoute>} />
            <Route path="/documents" element={<ProtectedRoute userOnly><Documents /></ProtectedRoute>} />
            <Route path="/integracoes" element={<ProtectedRoute userOnly><Integrations /></ProtectedRoute>} />
            <Route path="/pay-pix" element={<ProtectedRoute userOnly><PayPix /></ProtectedRoute>} />
            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
          <Analytics />
          <CookieConsent />
        </AuthProvider>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
  </ThemeProvider>
);

export default App;
