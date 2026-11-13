import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Ensure global React and ReactDOM exist for EntryTool & EntryLMS
;(window as any).React = React
;(window as any).ReactDOM = ReactDOM

ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
