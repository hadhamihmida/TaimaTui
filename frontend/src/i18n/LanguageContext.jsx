import React, { createContext, useContext, useState, useEffect } from 'react';
import fr from './fr.json';
import en from './en.json';
import ar from './ar.json';

const translations = { fr, en, ar };

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(() => {
    const saved = localStorage.getItem('taima_locale');
    if (saved && ['fr', 'en', 'ar'].includes(saved)) {
      return saved;
    }
    const browserLang = navigator.language?.slice(0, 2);
    if (browserLang && ['fr', 'en', 'ar'].includes(browserLang)) {
      return browserLang;
    }
    return 'fr';
  });

  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
    localStorage.setItem('taima_locale', lang);
  }, [lang, dir]);

  const setLang = (newLang) => {
    if (['fr', 'en', 'ar'].includes(newLang)) {
      setLangState(newLang);
    }
  };

  const t = (keyPath, fallback = '') => {
    if (!keyPath) return fallback;
    const parts = keyPath.split('.');
    let current = translations[lang];

    for (const part of parts) {
      if (current && typeof current === 'object' && part in current) {
        current = current[part];
      } else {
        // Fallback en français si la clé manque dans la langue active
        let frCurrent = translations.fr;
        for (const frPart of parts) {
          if (frCurrent && typeof frCurrent === 'object' && frPart in frCurrent) {
            frCurrent = frCurrent[frPart];
          } else {
            return fallback || keyPath;
          }
        }
        return frCurrent;
      }
    }

    return typeof current === 'string' ? current : fallback || keyPath;
  };

  return (
    <LanguageContext.Provider value={{ lang, dir, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useTranslation() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useTranslation must be used within a LanguageProvider');
  }
  return context;
}
