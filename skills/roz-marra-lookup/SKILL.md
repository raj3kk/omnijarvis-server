---
name: roz-marra-lookup
description: Everyday lookups with dated, sourced answers: gold/silver, petrol/diesel and mandi prices, flight status, cricket score, currency conversion, AQI, calculator/unit/EMI. Use when the user asks "aaj sone ka bhav", "petrol rate", "score kya hai" or any roz-marra hisaab.
allowed-tools: COMMON_SERVICE
gate: none
origin: catalog
category: research
tier: free
---

# Roz-Marra Lookup

Use this skill for everyday lookups: "aaj sone ka bhav", "petrol ka rate", "makka mandi bhav", "flight 6E123 status", "cricket score", "100 dollar kitne rupaye", "AQI batao", calculator, unit conversion and EMI hisaab.

## Steps

1. Run the COMMON_SERVICE executor with the user's exact words. Intent and entities are extracted in code; search queries are built from validated entities, never the raw utterance.
2. Currency uses the keyless Frankfurter daily rate and always shows the rate date. AQI uses Open-Meteo modelled air quality and is labelled as a model estimate, not a CPCB station reading.
3. Gold, fuel, mandi, flight status and cricket use an entity-built web search answered from extracted result cards. Every number carries its source and date; a stale rate is labelled stale, never presented as today's.
4. Calculator, unit conversion, percentage and EMI run on-device with exact arithmetic. EMI always reports total interest too. Bigha/kattha vary by district, so ask the district measure instead of assuming.

## Limits

- No non-commercial flight API (AviationStack/OpenSky) and no unofficial price feed is hard-depended on; native feeds need the recorded licence/key decisions first.
- Mandi prices are wholesale modal prices, not retail — say so every time. Gold rates exclude GST and making charges — say so.
- Roz-marra lookup rides the COMMON_SERVICE executor. Until that app release lands, say plainly when the action needs the new executor instead of pretending it worked.
