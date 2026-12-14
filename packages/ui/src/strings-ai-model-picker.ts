import type { Lang } from '@genoffice/i18n'

export interface AiModelPickerStrings {
  /** chip tooltip / list heading */
  title: string
  /** chip text while no provider is usable yet */
  choose: string
  /** last row: jump to Settings › AI Model */
  manage: string
  /** EliteOffice: row under a program that is installed but signed out */
  signedOut: string
}

export const AI_MODEL_PICKER_STRINGS: Record<Lang, AiModelPickerStrings> = {
  zh: {
    title: '模型',
    choose: '选择模型',
    manage: '管理模型…',
    signedOut: '未登录：请先登录此程序',
  },
  en: {
    title: 'Model',
    choose: 'Choose model',
    manage: 'Manage models…',
    signedOut: 'Not signed in: sign in to this program first',
  },
  ja: {
    title: 'モデル',
    choose: 'モデルを選択',
    manage: 'モデルを管理…',
    signedOut: '未サインイン：先にこのプログラムでサインインしてください',
  },
  ko: {
    title: '모델',
    choose: '모델 선택',
    manage: '모델 관리…',
    signedOut: '로그인되지 않음: 먼저 이 프로그램에 로그인하세요',
  },
  fr: {
    title: 'Modèle',
    choose: 'Choisir un modèle',
    manage: 'Gérer les modèles…',
    signedOut: 'Non connecté : connectez-vous d’abord à ce programme',
  },
  de: {
    title: 'Modell',
    choose: 'Modell wählen',
    manage: 'Modelle verwalten…',
    signedOut: 'Nicht angemeldet: zuerst in diesem Programm anmelden',
  },
  es: {
    title: 'Modelo',
    choose: 'Elegir modelo',
    manage: 'Gestionar modelos…',
    signedOut: 'Sin sesión: inicia sesión primero en este programa',
  },
  th: {
    title: 'โมเดล',
    choose: 'เลือกโมเดล',
    manage: 'จัดการโมเดล…',
    signedOut: 'ยังไม่ได้ลงชื่อเข้าใช้: ลงชื่อเข้าใช้โปรแกรมนี้ก่อน',
  },
  id: {
    title: 'Model',
    choose: 'Pilih model',
    manage: 'Kelola model…',
    signedOut: 'Belum masuk: masuk ke program ini terlebih dahulu',
  },
  ru: {
    title: 'Модель',
    choose: 'Выбрать модель',
    manage: 'Управление моделями…',
    signedOut: 'Вход не выполнен: сначала войдите в эту программу',
  },
  ar: {
    title: 'النموذج',
    choose: 'اختيار النموذج',
    manage: 'إدارة النماذج…',
    signedOut: 'لم يتم تسجيل الدخول: سجّل الدخول إلى هذا البرنامج أولاً',
  },
  pt: {
    title: 'Modelo',
    choose: 'Escolher modelo',
    manage: 'Gerenciar modelos…',
    signedOut: 'Sem sessão: entre neste programa primeiro',
  },
  it: {
    title: 'Modello',
    choose: 'Scegli modello',
    manage: 'Gestisci modelli…',
    signedOut: 'Accesso non effettuato: accedi prima a questo programma',
  },
  pl: {
    title: 'Model',
    choose: 'Wybierz model',
    manage: 'Zarządzaj modelami…',
    signedOut: 'Nie zalogowano: najpierw zaloguj się w tym programie',
  },
  cs: {
    title: 'Model',
    choose: 'Vybrat model',
    manage: 'Spravovat modely…',
    signedOut: 'Nepřihlášeno: nejprve se přihlaste v tomto programu',
  },
  nl: {
    title: 'Model',
    choose: 'Model kiezen',
    manage: 'Modellen beheren…',
    signedOut: 'Niet aangemeld: meld je eerst aan in dit programma',
  },
  ms: {
    title: 'Model',
    choose: 'Pilih model',
    manage: 'Urus model…',
    signedOut: 'Belum log masuk: log masuk ke program ini dahulu',
  },
  he: {
    title: 'מודל',
    choose: 'בחירת מודל',
    manage: 'ניהול מודלים…',
    signedOut: 'לא מחובר: התחבר תחילה לתוכנה זו',
  },
  hi: {
    title: 'मॉडल',
    choose: 'मॉडल चुनें',
    manage: 'मॉडल प्रबंधित करें…',
    signedOut: 'साइन इन नहीं है: पहले इस प्रोग्राम में साइन इन करें',
  },
  'zh-TW': {
    title: '模型',
    choose: '選擇模型',
    manage: '管理模型…',
    signedOut: '未登入：請先登入此程式',
  },
  vi: {
    title: 'Mô hình',
    choose: 'Chọn mô hình',
    manage: 'Quản lý mô hình…',
    signedOut: 'Chưa đăng nhập: hãy đăng nhập vào chương trình này trước',
  },
  tr: {
    title: 'Model',
    choose: 'Model seç',
    manage: 'Modelleri yönet…',
    signedOut: 'Oturum açılmadı: önce bu programda oturum açın',
  },
  hu: {
    title: 'Modell',
    choose: 'Modell kiválasztása',
    manage: 'Modellek kezelése…',
    signedOut: 'Nincs bejelentkezve: előbb jelentkezzen be ebbe a programba',
  },
}
