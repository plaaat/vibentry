import React from 'react'
import ReactDOM from 'react-dom/client'
import * as ReactAll from 'react'
import * as ReactDOMAll from 'react-dom'
import './index.css'
import App from './App.tsx'

// Ensure global React and ReactDOM exist for EntryTool & EntryLMS
;(window as any).React = ReactAll
;(window as any).ReactDOM = ReactDOMAll

ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
