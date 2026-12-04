/**
 * File: src/components/AuthScreen.tsx
 * Description: Authentication login screen supporting Google sign-in and guest mode.
 * Author: Luke Frohling
 */

import React, { useState } from 'react';
import { auth } from '../firebase';
import { signInWithPopup, GoogleAuthProvider } from 'firebase/auth';
import { processGuestName } from '../utils/nameProcessor';

interface AuthProps {
  onLogin: (identifier: string, isGuest: boolean) => void;
}

export const AuthScreen: React.FC<AuthProps> = ({ onLogin }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [showGuestLogin, setShowGuestLogin] = useState(false);

  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const handleGoogleLogin = async () => {
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    setError('');
    try {

      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, provider);

      const ownerEmail = (import.meta.env.VITE_OWNER_EMAIL || 'jane.doe@example.com').trim().toLowerCase();
      const userEmail = (result.user.email || '').trim().toLowerCase();
      if (userEmail === ownerEmail) {
        onLogin(result.user.email || ownerEmail, false);
      } else {
        // Hand off unregistered Google login to App.tsx so it wipes the session & displays the notice + revocation guide
        onLogin(result.user.displayName || result.user.email || 'Portfolio Visitor', false);
      }
    } catch (err: any) {
      console.error('Google login failed:', err);
      setError(`Google login failed: ${err.message || 'Unknown error'}`);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const validateAndLogin = (name: string, isGuest: boolean) => {
      const sanitizedInput = processGuestName(name || 'Guest');
      onLogin(sanitizedInput, isGuest);
  }

  const handleGuestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    validateAndLogin(username || 'Guest', true);
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-slate-950 text-white p-4">
      <div className="bg-slate-900 p-8 rounded-2xl border border-slate-700 w-full max-w-md shadow-2xl space-y-5">
        <h2 className="text-xl font-bold text-center">Sign In to OmniBase</h2>

        {/* Upfront Visual Registration Notice */}
        <div className="bg-amber-950/50 border border-amber-500/40 rounded-xl p-3.5 text-xs text-amber-100 space-y-1.5 leading-relaxed">
          <div className="font-bold text-amber-300 uppercase tracking-wider text-[10px]">
            ⚠️ Notice: New Registrations Currently Closed
          </div>
          <p>
            New user account registrations are currently closed while OmniBase is in private preview. Logging in with an unregistered Google account <strong>will not grant extra access</strong> beyond the standard <strong>Demo Sandbox</strong> (or <strong>Free Visitor API Key</strong> mode).
          </p>
        </div>
        
        <button 
          onClick={handleGoogleLogin} 
          disabled={isLoggingIn}
          className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 rounded-xl font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-lg shadow-indigo-600/25"
        >
          {isLoggingIn ? 'Signing in...' : 'Login with Google'}
        </button>
        

        <p className="text-center text-slate-300 text-sm font-medium mb-4">Demo Mode: type your Full Name and tap submit 😊</p>

        {showGuestLogin ? (
          <form onSubmit={handleGuestSubmit} className="space-y-4">
            <button type="submit" className="w-full p-2 bg-emerald-600 rounded font-semibold">Enter as Guest</button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); validateAndLogin(username || 'Guest', true); }} className="flex gap-2">
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="... or simply leave it blank and tap submit"
              className="flex-1 p-2.5 bg-slate-800 border border-slate-700 rounded-lg text-sm"
            />
            <button type="submit" className="px-4 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-lg text-sm font-semibold cursor-pointer">Submit</button>
          </form>
        )}

        {error && <p className="text-amber-400 mt-4 text-sm text-center">{error}</p>}
        
      </div>
    </div>
  );
};
