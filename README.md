# SYNAPSE

A social-media-style live feed of new research papers, built on the same data as CORTEX.

- Sources: OpenAlex, arXiv, Europe PMC, bioRxiv/medRxiv
- Follow fields, get notifications for new papers
- Each paper: the question / what they found / what they did not find or limits (extracted from the abstract)

Static `index.html` + Vercel function `api/proxy.js` (CORS proxy for arXiv and bioRxiv).
