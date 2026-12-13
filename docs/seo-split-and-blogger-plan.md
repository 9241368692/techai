# SEO split (India vs Global) and Blogger redirect plan
Owner decision 13 Dec 2026. Agents: read this together with docs/seo-playbook.md. Field `"audience"` in blogger/network.json decides which column applies.

## Part 1. Two SEO tracks

| | INDIA (jobs, ecommerce, education) | GLOBAL (techai, marketing, cyber, cloud) |
|---|---|---|
| Reader | Indian, often mobile, English + Hinglish | US first, then UK, Canada, Australia |
| Keyword research | Search as an Indian user (Google India). English + Hinglish phrases: kaise, apply, last date, fees, free, 2026 | Search as a US user (Google US). US English only. Evergreen, high-intent topics (hosting, VPS, backups, password managers, VPN, identity theft, phishing, SEO, email marketing, analytics, AI tools) |
| Topic types | Govt schemes, exams, scholarships, jobs with official careers page, UPI, shopping guides | How-to, comparisons without invented reviews, security alerts, tool explainers, pricing pages |
| Sources | Official Indian portals (NSP, NPCI, RBI, UIDAI, employer careers page) | FTC, CISA, NIST, FBI IC3, UK NCSC/Action Fraud, Canadian Anti-Fraud Centre, Scamwatch, vendor help pages |
| Currency / units | INR | USD as shown on the official page, never converted |
| Language tag | en-IN (schema inLanguage, RSS language) | en-US |
| Title / meta style | Plain, can include the year and "India" where true | Plain US English, no India wording |
| Ending of scam articles | 1930 / cybercrime.gov.in (only if an India blog ever covers scams) | Fraud-reporting links for US, UK, CA, AU |
| Search Console | Watch queries and country = India | Watch queries and country = US, UK, CA, AU |
| GA4 check (weekly) | India share of users should be high | US/UK/CA/AU share should grow |
| Success sign | Impressions and clicks from India in 2-4 weeks | Impressions from US in 4-8 weeks (new sites rank slowly) |

Common to both: answer-first paragraph, FAQ + FAQPage JSON-LD, internal links, official links, keyword in alt, humanizer pass, `scripts/seo-check.py` with zero FAIL, no affiliate links, no invented reviews, no income promises.

### Honest risk: the .in domain
`wfhjob.in` is a country-code domain. Google treats a .in domain as aimed at India by default, and subdomains cannot be geo-targeted separately. The 4 global blogs can still rank in the US, but it is harder and slower than on a .com. Plan:
1. Now: keep building on the subdomains (traffic and AdSense still count by visitor country, not by domain).
2. After 4-6 weeks, check Search Console country split for tech/safe/host/grow. If US impressions stay very low, buy a neutral .com for the global blogs and move them (301 from the old subdomains, same paths).
3. Do not move anything before that data exists.

## Part 2. Blogger -> new domain plan
Facts: all 47 live Blogger posts keep the SAME path on the new sites (blogger/url-map.json), so every old URL maps 1:1 by swapping the host. Blogger cannot do server-side 301s, and Search Console "Change of address" does not work for blogspot.com.

Stage 0 (done): Blogger posting stopped; new sites built from posts/.
Stage 1 (now, no risk): confirm on every new site: self canonical, no noindex, sitemap submitted, pages indexed (Search Console > Pages).
Stage 2 (after about 7 days, when the new homepages and at least half the posts are indexed): in each Blogger theme add, in <head> of every post and the homepage, `<link rel="canonical" href="https://<new-domain><same path>"/>`. No redirect yet. Do one blog first (Host Smart), wait 3 days, check Search Console for errors, then the others.
Stage 3 (after about 14 days and only if Stage 2 shows no problems): add a redirect in the Blogger theme: `<meta http-equiv="refresh" content="0;url=NEW_URL">` plus a small script `location.replace(NEW_URL)`, same path on the new domain, homepage to homepage. Start with the lowest-traffic blog.
Stage 4 (optional, 3+ months): leave Blogger blogs in place as redirect stubs. Never delete them (keeps old links alive).

Rollback: remove the meta/script lines from the theme (keep a copy of the working theme XML before each change). Blogger themes are uploaded by the owner (Theme > Restore); I prepare the theme files named after the site, e.g. "Safe Online redirect theme.xml".

Do NOT start Stage 2 or 3 without the owner's OK for that stage.

## Part 3. Weekly checks (owner or agent)
- Monday: GA4 Traffic acquisition and country split per hostname; Search Console performance per site.
- If India blogs get <20% India users after 4 weeks, review Hinglish keywords. If global blogs get <20% US/UK/CA/AU after 4-6 weeks, apply the .com plan above.
