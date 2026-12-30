# The French encryption declaration

France wants to know about every program with encryption that is offered there. Apple asks for the agency's answer before
Loft can be in the French App Store. The agency is called ANSSI, the form is
[online](https://demarche.numerique.gouv.fr/commencer/declaration-relative-a-un-moyen-de-cryptologie), and it costs
nothing. One declaration covers Loft on every system. It also covers later versions, as long as their encryption stays the same.

What to put into each field is below. Whatever isn't listed stays empty.

## 1. Before the form

| It asks | Answer |
|---|---|
| Account | "Créer un compte demarche.numerique.gouv.fr". FranceConnect is only for people with a French identity |
| Pour vous / Pour un bénéficiaire | **Pour vous** (for yourself) |

## 2. Bénéficiaire (you)

| Field | Answer |
|---|---|
| Nature du bénéficiaire | **Le bénéficiaire est un particulier** (a private person). The fields for a company then don't matter |
| Civilité, Nom, Prénoms, Nationalité, Adresse, Numéro de téléphone, Adresse électronique | Title, surname, first names, nationality, address, phone, email |

## 3. Informations générales sur le moyen (the product)

| Field | Answer |
|---|---|
| Marque de distribution (brand) | `Loft` |
| Dénomination du moyen (name) | `Loft (Loft Chat)` |
| Version | `2.0.0` |
| Référence commerciale (product number) | `chat.loft.Loft` |
| Date de mise sur le marché (on the market since) | `30/12/2026` |
| Le bénéficiaire est-il le fabricant ? (are you the maker?) | **Oui** |

The name is what the answer will say, and Apple compares it with the name in the store. This way it fits both names.

## 4. Description fonctionnelle (what it is)

Tick **Logiciel** (software).

Description générale du moyen:

```text
Loft est une application de bureau gratuite et libre (licence GNU GPL 3.0 ou ultérieure) pour macOS, Windows et Linux, destinée au grand public. Elle réunit dans une seule fenêtre les sites web des services de messagerie que l'utilisateur emploie déjà (WhatsApp, Messenger, Slack, Telegram, Element et NextCloud Talk) et y ajoute des notifications, des compteurs de messages non lus et une icône. Elle repose sur Electron, qui contient le moteur web Chromium. Loft n'est pas un outil de chiffrement : la cryptographie sert à protéger les connexions avec ces services.
```

> Loft is a free, open source desktop app (GNU GPL 3.0 or later) for macOS, Windows and Linux, for the general public. It
> brings the websites of the messaging services the user already has into one window, and adds notifications, unread counts
> and an icon. It is built on Electron, which contains the Chromium web engine. Loft is not an encryption tool: the
> cryptography protects the connections with these services.

Fonction principale: **Envoi, stockage, réception d'informations** (sending, storing, receiving information).

## 5. Description technique (the encryption)

Description des fonctionnalités cryptographiques:

```text
La cryptographie de communication est celle du moteur web Chromium (bibliothèques BoringSSL et WebRTC), intégrée telle qu'Electron la fournit. Elle assure la confidentialité, l'intégrité et l'authentification des connexions avec les serveurs des services (TLS 1.2, TLS 1.3 et QUIC) et la protection des appels audio et vidéo et du partage d'écran (DTLS et SRTP). Chromium met aussi à la disposition des pages web l'interface normalisée Web Cryptography du W3C. Loft n'ajoute aucun algorithme ni protocole propre. Son code n'utilise que des fonctions de hachage : SHA-256 pour l'empreinte des jetons d'accès des applications autorisées par l'utilisateur, et SHA-1 pour nommer des fichiers en cache, sans rôle de sécurité. Loft ne chiffre pas les données conservées sur l'ordinateur. Le chiffrement de bout en bout de certains services est réalisé par leur propre code, chargé depuis leur site, et ne fait pas partie de Loft. Tous les algorithmes sont publiés et normalisés. L'éditeur ne détient aucune clé.
```

> The cryptography for communication is that of the Chromium web engine (the libraries BoringSSL and WebRTC), as Electron
> supplies it. It gives confidentiality, integrity and authentication to the connections with the services' servers (TLS
> 1.2, TLS 1.3 and QUIC) and protects audio and video calls and screen sharing (DTLS and SRTP). Chromium also offers web
> pages the W3C's standard Web Cryptography interface. Loft adds no algorithm or protocol of its own. Its code uses only
> hash functions: SHA-256 for the fingerprints of the access tokens of apps the user has allowed, and SHA-1 to name cached
> files, with no part in security. Loft doesn't encrypt what it keeps on the computer. The end-to-end encryption of some
> services is done by their own code, loaded from their site, and isn't part of Loft. All algorithms are published and
> standardized. The maker holds no keys.

| Field | Answer |
|---|---|
| Catégories des fonctions | **Authentification, Intégrité, Confidentialité** |
| Protocoles | **Protocoles liés à la VoIP**, **SSL/TLS**, **Autre(s)** |
| D'autres protocoles | `QUIC (HTTP/3), DTLS, DTLS-SRTP (WebRTC)` |

## 6. Algorithmes (one entry for each row)

"Ajouter un élément pour Algorithme cryptographique" adds the next one. The key size field takes no commas or other special
characters, so it gets the largest size. The technical brochure has them all.

| Algorithme | Mode | Taille de clé | Fonction |
|---|---|---|---|
| `AES` | `GCM` | `256` | `Chiffrement et intégrité des connexions (TLS, QUIC, DTLS)` |
| `ChaCha20` | `Poly1305` | `256` | `Chiffrement et intégrité des connexions (TLS, QUIC, DTLS)` |
| `AES` | `CBC avec HMAC-SHA-1` | `256` | `Connexions TLS 1.2 avec d'anciens serveurs` |
| `AES` | `CTR avec HMAC-SHA-1, ou GCM` | `256` | `Chiffrement et intégrité des appels (SRTP)` |
| `ECDH` | `X25519, P-256, P-384` | `384` | `Échange de clés (TLS, QUIC, DTLS)` |
| `ML-KEM-768` | `Hybride avec X25519` | `NA` | `Échange de clés (TLS 1.3)` |
| `RSA` | `PSS, PKCS#1 v1.5` | `4096` | `Vérification des certificats, authentification des serveurs, échange de clés TLS 1.2` |
| `ECDSA` | `P-256, P-384` | `384` | `Vérification des certificats, authentification (TLS, DTLS)` |
| `ML-DSA` | `44, 65, 87` | `NA` | `Vérification de signatures (TLS 1.3)` |
| `SHA-256, SHA-384, SHA-512` | `HMAC, HKDF` | `NA` | `Intégrité, dérivation de clés, empreinte des jetons d'accès` |

## 7. Pièces à joindre (attachments)

| Field | File |
|---|---|
| Brochure commerciale | `brochure-commerciale.pdf` |
| Brochure technique | `brochure-technique.pdf` |
| Guide administrateur | `guide-administrateur.pdf` (optional) |
| Attestation | The form has a template to download in this section. Fill it in, sign it and upload it. "Agissant en la qualité de": `auteur et éditeur de Loft`. "Pour le compte de": `moi-même (particulier)`. It says that everything in the form is true and given in good faith, and promises to tell ANSSI without delay about anything that changes it |
| Document général, Extrait K bis | Only for companies |

To make the three PDFs again, open the HTML files in this folder in Chromium and print them.

## 8. Afterwards

Two emails come: that the form has arrived, and then a link to the "attestation de déclaration". Save that PDF. Loft's is
[`attestation.pdf`](attestation.pdf), from 30 December 2026. It also covers later versions, as long as Loft's encryption stays
the same. The PDF goes into App Store Connect, under App Information, "App Encryption Documentation":

| It asks | Answer |
|---|---|
| Which encryption | Standard algorithms, in addition to those in Apple's system |
| Available in France | Yes |
| File | The "attestation de déclaration" |

Apple then gives a code, which has to go into `mas` in `electron-builder.yml` as `ITSEncryptionExportComplianceCode`, along with
`ITSAppUsesNonExemptEncryption: true`.

## Where the list of algorithms comes from

Measured on 30 December 2026 in Electron 45.6.2 (Chromium 156): what it offers when it opens a TLS connection, and what two
ends of a WebRTC connection agree on. That was AES in CTR mode. GCM is in WebRTC's source as the second choice. When Electron gets a new version, compare it. A new declaration is needed only if the
kind of encryption changes.
