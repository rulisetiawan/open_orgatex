import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api, { AUTH_TOKEN_KEY } from '../services/api';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem(AUTH_TOKEN_KEY);
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    try {
      localStorage.removeItem(AUTH_TOKEN_KEY);
    } catch {
      // ignore
    }
    setToken(null);
    setUser(null);
  }, []);

  const verifySession = useCallback(async () => {
    let savedToken = null;
    try {
      savedToken = localStorage.getItem(AUTH_TOKEN_KEY);
    } catch {
      savedToken = null;
    }

    if (!savedToken) {
      setUser(null);
      setToken(null);
      setLoading(false);
      return;
    }

    try {
      const res = await api.get('/auth/me');
      setUser(res.data?.user || null);
      setToken(savedToken);
    } catch {
      clearSession();
    } finally {
      setLoading(false);
    }
  }, [clearSession]);

  useEffect(() => {
    verifySession();
  }, [verifySession]);

  useEffect(() => {
    const onUnauthorized = () => {
      clearSession();
    };
    window.addEventListener('orgatex:unauthorized', onUnauthorized);
    return () => window.removeEventListener('orgatex:unauthorized', onUnauthorized);
  }, [clearSession]);

  const login = useCallback(async (username, password, rememberMe = false) => {
    const res = await api.post('/auth/login', {
      username,
      password,
      remember_me: rememberMe,
    });
    const nextToken = res.data?.token;
    const nextUser = res.data?.user;
    if (!nextToken || !nextUser) {
      throw new Error('Respons login tidak valid dari server.');
    }
    try {
      localStorage.setItem(AUTH_TOKEN_KEY, nextToken);
    } catch {
      // ignore
    }
    setToken(nextToken);
    setUser(nextUser);
    return nextUser;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Tetap bersihkan sesi lokal meski server tidak merespons
    } finally {
      clearSession();
    }
  }, [clearSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        isAuthenticated: Boolean(user && token),
        login,
        logout,
        refreshUser: verifySession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
};
