import React, { createContext, useContext, useState, useEffect } from 'react';
import { apiRequest, setAccessToken } from '../services/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Vérifier la session au démarrage via /auth/refresh puis /auth/me
  useEffect(() => {
    async function checkSession() {
      try {
        const refreshData = await apiRequest('/auth/refresh', { method: 'POST' });
        if (refreshData?.accessToken && refreshData?.user) {
          setAccessToken(refreshData.accessToken);
          setUser(refreshData.user);
        }
      } catch (_err) {
        // Aucune session active
        setUser(null);
        setAccessToken(null);
      } finally {
        setLoading(false);
      }
    }

    checkSession();
  }, []);

  const login = async (email, password) => {
    const data = await apiRequest('/auth/login', {
      method: 'POST',
      body: { email, password },
    });

    setAccessToken(data.accessToken);
    setUser(data.user);
    return data.user;
  };

  const register = async (payload) => {
    return apiRequest('/auth/register', {
      method: 'POST',
      body: payload,
    });
  };

  const logout = async () => {
    try {
      if (typeof window !== 'undefined') {
        if (window.BroadcastChannel) {
          const bc = new BroadcastChannel('taima_sync_channel');
          bc.postMessage({ type: 'LOGOUT' });
          bc.close();
        }
        localStorage.setItem('taima_logout_sync', Date.now().toString());
      }
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch (_err) {
      // Ignorer
    }
    setAccessToken(null);
    setUser(null);
  };

  const refreshMe = async () => {
    try {
      const data = await apiRequest('/auth/me');
      setUser(data.user);
      return data.user;
    } catch (_err) {
      setUser(null);
      return null;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        loading,
        login,
        register,
        logout,
        refreshMe,
        isAuthenticated: !!user,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
