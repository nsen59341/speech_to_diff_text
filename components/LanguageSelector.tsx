
import React from 'react';
import { Language } from '../types';

interface LanguageSelectorProps {
  currentLanguage: Language;
  onLanguageChange: (lang: Language) => void;
  disabled?: boolean;
}

const LanguageSelector: React.FC<LanguageSelectorProps> = ({ currentLanguage, onLanguageChange, disabled }) => {
  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">Target Language</label>
      <div className="flex gap-2 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
        {Object.values(Language).map((lang) => (
          <button
            key={lang}
            disabled={disabled}
            onClick={() => onLanguageChange(lang)}
            className={`flex-1 py-2 px-4 rounded-md text-sm font-medium transition-all ${
              currentLanguage === lang
                ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/20'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
            } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            {lang}
          </button>
        ))}
      </div>
    </div>
  );
};

export default LanguageSelector;
