import { BrowserRouter, Routes, Route, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useEffect, useContext, Suspense, lazy } from 'react';
import Layout from './components/Layout';
import HomePage from './pages/HomePage';
import TheaterPage from './pages/TheaterPage';
import MoviePage from './pages/MoviePage';
import LoginPage from './pages/LoginPage';
import ChangePasswordPage from './pages/ChangePasswordPage';
import AdminPage from './pages/admin/AdminPage';
import { AuthContext } from './contexts/AuthContext';
import { AuthProvider } from './contexts/AuthProvider';
import { SettingsProvider } from './contexts/SettingsProvider';
import { SettingsContext } from './contexts/SettingsContext';
import ProtectedRoute from './components/ProtectedRoute';
import RequirePermission from './components/RequirePermission';
import ErrorBoundary from './components/ErrorBoundary';
import { useTheme } from './hooks/useTheme';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ADMIN_PERMISSIONS } from './utils/adminPermissions';

// Lazy load devtools only in development
const ReactQueryDevtools = import.meta.env.DEV
  ? lazy(() =>
      import('@tanstack/react-query-devtools').then((module) => ({
        default: module.ReactQueryDevtools,
      }))
    )
  : () => null;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 0,
      refetchOnWindowFocus: true,
    },
  },
});

function LoadingScreen() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="text-center">
        <div className="inline-block animate-spin rounded-full h-12 w-12 border-b-2 border-primary"></div>
        <p className="mt-4 text-gray-600">Loading...</p>
      </div>
    </div>
  );
}

function CinemaRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/theater/${id}`} replace />;
}

function FilmRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/movie/${id}`} replace />;
}

export function AppRoutes() {
  const navigate = useNavigate();
  const { logout, isSessionLoading } = useContext(AuthContext);
  const { isLoadingPublic } = useContext(SettingsContext);

  // Apply theme globally
  useTheme();

  useEffect(() => {
    const handleUnauthorized = (event: Event) => {
      const customEvent = event as CustomEvent<{ originalPath: string; reason?: 'session_expired' }>;
      const reason = customEvent.detail?.reason;
      const isSessionExpired = reason === 'session_expired';

      if (isSessionExpired) {
        sessionStorage.setItem('auth:expired', '1');
      }
      
      // Logout user
      logout();
      
      // Navigate to login with original path
      navigate('/login', { 
        state: {
          from: { pathname: customEvent.detail.originalPath },
          reason,
        },
        replace: true 
      });
    };

    window.addEventListener('auth:unauthorized', handleUnauthorized);
    
    return () => {
      window.removeEventListener('auth:unauthorized', handleUnauthorized);
    };
  }, [logout, navigate]);

  // Show the loading screen while fetching initial settings or while the
  // Session check is pending, so no route, guard or header renders on an
  // unknown auth state.
  if (isLoadingPublic || isSessionLoading) {
    return <LoadingScreen />;
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/change-password"
          element={
            <ProtectedRoute>
              <ChangePasswordPage />
            </ProtectedRoute>
          }
        />
        <Route path="/cinema/:id" element={<CinemaRedirect />} />
        <Route path="/film/:id" element={<FilmRedirect />} />
        <Route path="/theater/:id" element={<TheaterPage />} />
        <Route path="/movie/:id" element={<MoviePage />} />
        <Route
          path="/admin"
          element={
            <RequirePermission anyOf={ADMIN_PERMISSIONS}>
              <AdminPage />
            </RequirePermission>
          }
        />
      </Routes>
    </Layout>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <SettingsProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </SettingsProvider>
        </AuthProvider>
        <Suspense fallback={null}>
          <ReactQueryDevtools initialIsOpen={false} />
        </Suspense>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
