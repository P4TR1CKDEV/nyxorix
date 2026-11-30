export const LEGAL_UPDATED = "November 30, 2026";

export const TERMS_OF_SERVICE = `NYXORIX — TERMS OF SERVICE
Last updated: ${LEGAL_UPDATED}

1. Acceptance of Terms
By accessing or using the NYXORIX web application, desktop software, or mobile software ("NYXORIX", "the Service"), created by P4TR1CK, you agree to be bound by these Terms of Service. If you do not agree, please discontinue use of the Service.

2. Description of the Service
NYXORIX is a cross-platform music player interface offering local library playback, playlist organization, synchronized lyrics display, smart queue ordering, and optional cloud synchronization across your personal devices. NYXORIX does not host, store, or distribute copyrighted audio recordings on its servers.

3. User Accounts & Responsibilities
• You may use NYXORIX in Guest mode or create an account to sync playlists, favorites, profile preferences, and multi-device playback status.
• You are responsible for safeguarding your account password and all activity under your account.
• You may change your password or permanently delete your account and associated cloud data at any time from Account Settings.

4. Third-Party Services, YouTube API & Intellectual Property
• Playback, search metadata, cover artwork, and lyrics may come from third-party platforms or user-owned local files. All trademarks, music, artwork, and lyrics remain the property of their respective copyright holders.
• The Web Player uses the official YouTube IFrame Player API for embedded video/audio playback. By using YouTube playback features in NYXORIX, you also agree to be bound by the YouTube Terms of Service (https://www.youtube.com/t/terms).
• You agree to use NYXORIX solely for lawful, personal, non-commercial listening and in compliance with applicable copyright laws in your jurisdiction.
• You may not abuse, scrape, reverse-engineer, or overload NYXORIX's API endpoints or attempt to access other users' data.

5. Announcements & Sponsored Content
NYXORIX may display announcements, update notifications, or sponsored cards inside the interface. External links lead to third-party sites governed by their own terms and privacy policies.

6. Copyright / DMCA Notice
NYXORIX respects intellectual property rights. If you believe any metadata or content linked through the Service infringes your copyright, please contact us at legal@nyxorix.online with details of the claim for prompt review and removal.

7. Disclaimer & Limitation of Liability
THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED. TO THE MAXIMUM EXTENT PERMITTED BY LAW, P4TR1CK AND NYXORIX CONTRIBUTORS SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES ARISING FROM YOUR USE OF THE SERVICE.

8. Changes & Termination
We may update these Terms or suspend accounts that violate them. Continued use of NYXORIX after updates constitutes acceptance of the revised Terms.

© 2026 NYXORIX · Made with love by P4TR1CK`;

export const PRIVACY_POLICY = `NYXORIX — PRIVACY POLICY
Last updated: ${LEGAL_UPDATED}

1. Overview
Your privacy matters. This Privacy Policy explains what information NYXORIX collects when you use our Web, Windows, or Android applications, how we use it, and how you can delete it at any time.

2. Information We Collect
• Guest Mode: No personal data is sent to our cloud database. Your playlists, favorites, and settings stay strictly on your own device.
• Registered Accounts: When you create an account, we store your chosen username, optional email address, optional display name, optional profile avatar image, and securely hashed password (never stored in plain text).
• Synced Music Metadata: To keep your devices in sync, we store track metadata (titles, artists, album names, artwork URLs), your playlists, favorite markers, listening history counts, Smart Queue artist affinity scores, and active device playback presence.
• Local Files: Audio files scanned from your computer or phone stay strictly on your device and are never uploaded to our servers.

3. How We Use Your Data
We use your information exclusively to:
• Authenticate your account and protect access via database Row-Level Security (RLS) so only you can read or modify your personal library;
• Synchronize playlists, liked songs, profile photo, and multi-device playback controls across your devices;
• Check for software updates and display service announcements.

We NEVER sell, rent, or trade your personal data to data brokers or third parties.

4. Infrastructure & Third-Party Processors
• Cloud Authentication & Database: Supabase (PostgreSQL with Row-Level Security).
• Web Hosting & Edge Routing: Cloudflare Pages & Pages Functions.
• Media & Lyrics Lookup: Search queries and track titles may be transmitted to third-party music/lyrics providers (such as YouTube, Deezer, Spotify oEmbed, or LRCLIB) strictly to fulfill your request. Embedded YouTube playback on the Web Player uses YouTube API Services and is subject to the Google Privacy Policy (https://policies.google.com/privacy).

5. Data Retention & Your Rights (Deletion / Export)
• You retain full control over your data.
• You can update your profile photo or password at any time inside Account Settings.
• You can permanently delete your account and all synced playlists, favorites, listening stats, and device sessions in one click via Account → Delete Account.
• You can export any playlist locally to .m3u8 or .json at any time.

6. Children's Privacy
NYXORIX is not directed to children under 13 (or the minimum digital consent age in your country). If we learn we have collected personal data from a child without parental consent, we will delete it promptly.

7. Contact
For privacy questions or data deletion requests, contact: privacy@nyxorix.online

© 2026 NYXORIX · Made with love by P4TR1CK`;

export const MIT_LICENSE = `MIT License

Copyright (c) 2026 P4TR1CK (NYXORIX)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
