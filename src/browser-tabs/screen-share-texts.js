'use strict';

/** Textes du sélecteur de partage d'écran, dans la langue du système (français par défaut). */
const TEXTS = {
  fr: {
    title: 'Partager votre écran',
    subtitle: '{site} souhaite partager le contenu de votre écran.',
    screens: 'Écrans',
    windows: 'Fenêtres',
    audio: 'Partager le son de l’ordinateur',
    share: 'Partager',
    cancel: 'Annuler',
    empty: 'Rien à partager ici.',
    permission: 'macOS doit autoriser Lasco à enregistrer l’écran : Réglages Système > Confidentialité et sécurité > Enregistrement de l’écran, puis relancez Lasco.',
    openSettings: 'Ouvrir les Réglages Système',
  },
  en: {
    title: 'Share your screen',
    subtitle: '{site} wants to share the contents of your screen.',
    screens: 'Screens',
    windows: 'Windows',
    audio: 'Share computer audio',
    share: 'Share',
    cancel: 'Cancel',
    empty: 'Nothing to share here.',
    permission: 'macOS must allow Lasco to record the screen: System Settings > Privacy & Security > Screen Recording, then restart Lasco.',
    openSettings: 'Open System Settings',
  },
};

function pickerTexts(locale) {
  const lang = String(locale || '').toLowerCase().slice(0, 2);
  return TEXTS[lang] || TEXTS.fr;
}

module.exports = { pickerTexts, TEXTS };
