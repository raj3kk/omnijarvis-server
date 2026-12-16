#!/usr/bin/env python3
"""Release freshness check (hub v93, audit B5 ki jad ka ilaaj).

Usage: check_release_freshness.py <delivered_version> <version_code>
Example: check_release_freshness.py 2.0.9 174

Site fallback (src/site.ts APK_VERSION) aur sabse nayi release
migration dono delivered version se milte hain ya nahi — nahi milte
to STALE print karke exit 1. APK delivery ke baad ye chalana
RELEASE_CHECKLIST.md ka kadam 6 hai, taaki hub registry phir
chupke peeche na reh jaye. Koi network, koi secret nahi.
"""
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    version, vc = sys.argv[1], sys.argv[2]
    site = open(os.path.join(ROOT, "src/site.ts"), encoding="utf8").read()
    m = re.search(r'APK_VERSION = "([^"]+)"', site)
    site_version = m.group(1) if m else "?"
    migrations = sorted(glob.glob(os.path.join(ROOT, "d1/migrations/*release*.sql")))
    latest = os.path.basename(migrations[-1]) if migrations else "none"
    latest_sql = open(migrations[-1], encoding="utf8").read() if migrations else ""
    mig_ok = f"'rel-{version}'" in latest_sql and f", {vc}," in latest_sql
    site_ok = site_version == version
    print(f"delivered: {version} vc{vc}")
    print(f"site fallback APK_VERSION: {site_version} ({'OK' if site_ok else 'STALE'})")
    print(f"latest release migration: {latest} ({'OK' if mig_ok else 'STALE'})")
    if site_ok and mig_ok:
        print("FRESH: hub registry delivered release par hai")
        return 0
    print("STALE: RELEASE_CHECKLIST.md ke kadam 2-11 baki hain (hosting faisla pehle)")
    return 1


if __name__ == "__main__":
    sys.exit(main())
