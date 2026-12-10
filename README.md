# Silent Reflections — Auto Poster

WhatsApp Channel (Silent Reflections) par rozana khud-ba-khud post karne wala chhota sa Node.js script.
Engine wahi hai jo aap ke CypherX bot mein hai (Baileys), magar ye alag chalta hai — bot ke code ko chhedta nahi.

## Kya karta hai

1. Aap ke WhatsApp number se login hota hai (QR ya pairing code)
2. Channel ka JID invite link se khud nikal leta hai
3. Rozana 3 waqt par (08:00, 13:00, 18:00 Asia/Karachi, yani har 5 ghante baad) `posts.json` se agla post channel mein bhej deta hai
4. Har bheje gaye post ka record `state.json` mein rakhta hai — dobara wahi post nahi jata
5. Queue khali ho to chup chap ruk jata hai (koi ghalat post nahi jata)

## Zaroori shart

Jis WhatsApp number se aap login karenge wo **Silent Reflections channel ka admin/owner** hona chahiye.
Warna channel mein bhejne ki ijazat nahi hogi (sirf subscribe karne wale ke tor par bhejna kaam nahi karega).

## Setup (5 minute)

```bash
cd channel-autoposter
npm install
cp .env.example .env
node autopost.js --jid      # pehli dafa QR scan karein, channel JID print hoga
node autopost.js --test     # apne hi number par ek post bhej kar check karein
node autopost.js            # scheduler chalu — chalta rahega
```

Phone se chalana ho (Termux) to bhi ye script theek chalti hai — is mein koi ML library nahi, sirf Baileys.

## Rozana 24/7 chalane ke liye

1. **VPS / laptop par:** `pm2 start autopost.js --name sr-autopost` (ya `nohup node autopost.js &`)
2. **Termux par:** `termux-wake-lock` ke baad `nohup node autopost.js > log.txt 2>&1 &`
3. Session ek dafa bana to `auth/` folder save rakhein — dobara QR nahi maangega

## Commands

| Command | Kaam |
|---|---|
| `node autopost.js` | scheduler (default) |
| `node autopost.js --jid` | channel JID print kar ke exit |
| `node autopost.js --now` | agla post foran bhej do |
| `node autopost.js --test` | apne number par test post |
| `node autopost.js --status` | queue aur last sends dikhao |

## Rozana post badalna

`posts.json` kholen, `posts` array mein naya object daal dein:

```json
{ "id": "sr-009", "text": "یہاں نیا پوسٹ لکھیں\n\n#SilentReflections" }
```

`id` har post ka unique hona chahiye. Script hamesha tarteeb se agla unsent post uthata hai.

**Cadence badalni ho?** `times` array badal dein:

```json
"times": ["08:00", "13:00", "18:00", "23:00"]
```

Upar wala 4 posts/din (har 5 ghante) karega. Har slot par queue se agla post jata hai, is liye queue ka content usi hisaab se barhana parta hai.

Abhi queue mein *90 posts* hain, 3 posts/din ke hisaab se poora *30 din* chalega.

## Media (image/video) ke bare mein sach

Text posts channel mein bilkul theek jate hain. **Media bhejne ke liye Baileys mein extra patch chahiye hota hai**
(CDN path `/newsletter/...` aur E2EE fields hatane wale changes), warna image channel mein grey/invisible aa jati hai.
Is liye ye script filhaal sirf text ke liye set hai. Media chahiye ho to alag se patch karna padega.

## Files

- `autopost.js` — main script
- `posts.json` — content queue + schedule
- `state.json` — kis post kab gaya (auto banta hai)
- `auth/` — WhatsApp session (auto banta hai, kisi ko na dein)
- `.env` — settings (secret)

## Termux (phone par chalane ka tareeqa)

```bash
pkg update -y && pkg upgrade -y
pkg install -y git nodejs-lts
git clone https://github.com/hamas3492/silent-reflections-autoposter.git
cd silent-reflections-autoposter
npm install

# pehli dafa: login + channel JID
node autopost.js --jid

# test post apne number par
node autopost.js --test

# scheduler 24/7 chalao
termux-wake-lock
nohup node autopost.js > log.txt 2>&1 &

# dekhne ke liye
tail -f log.txt
```

**Zaroori Termux tips**

1. Termux ko phone ki battery optimization se exempt karein, warna Android background process band kar deta hai
2. `termux-wake-lock` lazmi chalayein (upar command mein hai)
3. Band karne ke liye: `pkill -f autopost.js`
4. `auth/` folder delete na karein, warna dobara QR scan karna padega
5. Phone reboot hone par script khud start nahi hogi, dobara `nohup` wali line chalayein (ya Termux:Boot app use karein)

## Agar "bad-request" ya "Connection closed (515)" aaye

1. `git pull` karein (ab script Baileys 7.2.0 par hai, jis mein WhatsApp ka naya protocol fix hai)
2. `npm install` dobara chalayein
3. Pehli dafa QR scan ke baad "515" aana normal hai, script khud reconnect karti hai
4. Channel JID invite se nahi mile to `.env` mein `CHANNEL_JID=1203...@newsletter` rakh dein
5. Pehle chal rahi script band karein: `pkill -f autopost.js`
