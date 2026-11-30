// The home icon is shown only to someone who is signed in.
const signedIn = async (path) => Boolean((await (await fetch(path, { credentials: 'same-origin' })).json()).user);
const [customer, admin] = await Promise.all([signedIn('/api/me'), signedIn('/api/admin/me')]);
document.querySelector('header .home').hidden = !(customer || admin);
