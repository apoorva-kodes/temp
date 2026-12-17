/**
 * AP Study Resource Hub - Core Application Logic
 */

const state = {
    supabase: null,
    currentUser: null,
    currentProfile: null,
    resources: [],
    savedFileIds: [],
    activeScreen: 'auth',   // 'auth', 'username-setup', 'feed', 'search', 'community', 'add-resource', 'admin-panel', 'reports', 'messages'
    searchQuery: '',
    selectedSubject: 'ALL',
    selectedTag: 'ALL',
    isDemoMode: false,
    demoResources: [],
    isAdmin: false,
    isModerator: false,
    adminViewActive: false,
    modViewActive: false,
    selectedChatUserId: null,
    allProfilesCache: [],
    realtimeChannel: null,
    isNewSignupSession: false,
    aiChatOpen: false,
    aiChatMessages: [],
    aiChatBusy: false
};

const AP_SUBJECTS = [
    'AP Physics C: Mechanics',
    'AP Physics C: E&M',
    'AP Calculus BC',
    'AP Calculus AB',
    'AP Chemistry',
    'AP Biology',
    'AP Computer Science A',
    'AP US History',
    'AP Statistics',
    'AP Micro/Macroeconomics',
    'AP World History',
    'AP Environmental Science'
];

const BUCKET_NAME = 'user-files';
const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.ogg', '.mov', '.mp3', '.wav', '.m4a', '.pdf'];

document.addEventListener('DOMContentLoaded', async () => {
    initSupabaseClient();
    initAiChatbot();
    setupEventListeners();
    await checkInitialSession();
});

function initSupabaseClient() {
    const url = window.SUPABASE_URL;
    const key = window.SUPABASE_ANON_KEY;

    if (url && key && url.includes('supabase.co') && !url.includes('your-supabase-project')) {
        try {
            state.supabase = window.supabase.createClient(url, key);
            state.isDemoMode = false;
        } catch (err) {
            enableDemoMode();
        }
    } else {
        enableDemoMode();
    }
}

function enableDemoMode() {
    state.isDemoMode = true;
    const localSaved = localStorage.getItem('ap_hub_demo_resources');
    if (localSaved) {
        try { state.demoResources = JSON.parse(localSaved); }
        catch (e) { state.demoResources = getDefaultDemoResources(); }
    } else {
        state.demoResources = getDefaultDemoResources();
        saveDemoResources();
    }
}

function getDefaultDemoResources() {
    return [{
        id: 'res-1',
        user_id: 'user-deal',
        username: 'Mr. Deal',
        title: 'AP Physics C: Mechanics Gauss Law Progress Check & Solutions',
        subject: 'AP Physics C: Mechanics',
        tags: ['Progress Check', 'Gauss Law', 'FRQ'],
        file_url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
        file_name: 'Gauss_Law_FRQ_Solutions.pdf',
        file_size: 1048576,
        file_path: 'user-deal/1700000000000-Gauss_Law_FRQ_Solutions.pdf',
        created_at: new Date(Date.now() - 3600000 * 24 * 2).toISOString()
    }];
}

function saveDemoResources() {
    localStorage.setItem('ap_hub_demo_resources', JSON.stringify(state.demoResources));
}

function loadSavedFileIds() {
    if (!state.currentUser) return;
    const key = `ap_hub_saved_files_${state.currentUser.id}`;
    const raw = localStorage.getItem(key);
    state.savedFileIds = raw ? JSON.parse(raw) : [];
}

function persistSavedFileIds() {
    if (!state.currentUser) return;
    localStorage.setItem(`ap_hub_saved_files_${state.currentUser.id}`, JSON.stringify(state.savedFileIds));
}

function toggleStarFile(resourceId) {
    const idx = state.savedFileIds.indexOf(resourceId);
    if (idx > -1) {
        state.savedFileIds.splice(idx, 1);
        showToast('File removed from Saved Files', 'info');
    } else {
        state.savedFileIds.push(resourceId);
        showToast('File added to Saved Files!', 'success');
    }
    persistSavedFileIds();
    renderAllViews();
}

async function checkInitialSession() {
    if (state.isDemoMode) {
        const demoUser = localStorage.getItem('ap_hub_demo_user');
        if (demoUser) {
            const userObj = JSON.parse(demoUser);
            state.currentUser = userObj;
            state.currentProfile = { username: userObj.username || 'demo_user', agreed_policy: !!userObj.agreed_policy };
            loadSavedFileIds();
            await checkUserRoles(userObj.id);
            subscribeToIncomingMessages();
            if (!state.currentProfile.agreed_policy) {
                promptPrivacyPolicy(async () => {
                    switchScreen('feed');
                    await loadResources();
                });
            } else {
                switchScreen('feed');
                await loadResources();
            }
        } else {
            switchScreen('auth');
        }
        updateNavUI();
        return;
    }

    state.supabase.auth.onAuthStateChange(async (event, session) => {
        if (session && session.user) {
            state.supabase.realtime.setAuth(session.access_token);
            state.currentUser = session.user;
            loadSavedFileIds();
            await fetchUserProfile(session.user.id);
            await checkUserRoles(session.user.id);
            subscribeToIncomingMessages();
        } else {
            if (state.realtimeChannel) {
                state.supabase.removeChannel(state.realtimeChannel);
                state.realtimeChannel = null;
            }
            state.currentUser = null;
            state.currentProfile = null;
            state.isAdmin = false;
            state.isModerator = false;
            switchScreen('auth');
            updateNavUI();
        }
    });

    const { data: { session }, error } = await state.supabase.auth.getSession();
    if (error) showPlainError(error.message);
    if (!session) switchScreen('auth');
}

function subscribeToIncomingMessages() {
    if (state.realtimeChannel && state.realtimeUserId === state.currentUser.id) return; // already subscribed

    if (state.realtimeChannel) state.supabase.removeChannel(state.realtimeChannel);
    state.realtimeUserId = state.currentUser.id;

    state.realtimeChannel = state.supabase
        .channel(`messages_room_${state.currentUser.id}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'messages',
                filter: `receiver_id=eq.${state.currentUser.id}`
            },
            (payload) => {
                console.log(new Date().toISOString(), 'Realtime INSERT received:', payload.new);
                const newMsg = payload.new;
                if (!newMsg) return;

                // If there is no conversation selected, remember the sender so
                // the recipient's Inbox opens directly to this new conversation.
                if (newMsg.receiver_id === state.currentUser.id && !state.selectedChatUserId) {
                    state.selectedChatUserId = newMsg.sender_id;
                    if (state.activeScreen === 'messages') {
                        renderUsersListInMessages(state.allProfilesCache);
                    }
                }

                // Append to the open chat thread (if it belongs to it)
                appendLiveMessage(newMsg);

                // Trigger if current user is receiver
                if (newMsg.receiver_id === state.currentUser.id) {
                    showToast('New message received!', 'info');

                    // Trigger browser native notification if permitted
                    if (window.Notification && Notification.permission === 'granted') {
                        new Notification('AP Hub Message', { body: newMsg.content });
                    }
                }
            }
        )
        .subscribe((status, err) => {
            console.log(new Date().toISOString(), 'Realtime status:', status, err || '');
            if (status === 'SUBSCRIBED') {
                // Catch up on anything missed while disconnected
                if (state.activeScreen === 'messages') renderMessageHistory();

                if (window.Notification && Notification.permission === 'default') {
                    Notification.requestPermission();
                }
            }
        });
}

async function checkUserRoles(userId) {
    if (state.isDemoMode) {
        state.isAdmin = true;
        state.isModerator = true;
        updateRoleTogglesUI();
        return;
    }

    try {
        const { data: adminData } = await state.supabase
            .from('admins')
            .select('user_id')
            .eq('user_id', userId)
            .maybeSingle();

        state.isAdmin = !!adminData;
    } catch (e) {
        state.isAdmin = false;
    }

    try {
        const { data: modData } = await state.supabase
            .from('moderators')
            .select('user_id')
            .eq('user_id', userId)
            .maybeSingle();

        state.isModerator = !!modData;
    } catch (e) {
        state.isModerator = false;
    }

    updateRoleTogglesUI();
}

function updateRoleTogglesUI() {
    const adminWrapper = document.getElementById('admin-toggle-wrapper');
    const modWrapper = document.getElementById('mod-toggle-wrapper');

    if (state.isAdmin) adminWrapper?.classList.remove('hidden');
    else adminWrapper?.classList.add('hidden');

    if (state.isModerator) modWrapper?.classList.remove('hidden');
    else modWrapper?.classList.add('hidden');
}

function resetStaffViewModes() {
    state.adminViewActive = false;
    state.modViewActive = false;

    const adminBtn = document.getElementById('admin-toggle-btn');
    const adminCircle = document.getElementById('admin-toggle-circle');
    adminBtn?.classList.remove('bg-emerald-500');
    adminBtn?.classList.add('bg-slate-700');
    adminCircle?.classList.remove('translate-x-5');

    const modBtn = document.getElementById('mod-toggle-btn');
    const modCircle = document.getElementById('mod-toggle-circle');
    modBtn?.classList.remove('bg-amber-500');
    modBtn?.classList.add('bg-slate-700');
    modCircle?.classList.remove('translate-x-5');
}

function toggleAdminViewMode() {
    if (!state.isAdmin) return;
    const nextAdminState = !state.adminViewActive;
    resetStaffViewModes();
    state.adminViewActive = nextAdminState;

    const btn = document.getElementById('admin-toggle-btn');
    const circle = document.getElementById('admin-toggle-circle');

    if (state.adminViewActive) {
        btn?.classList.remove('bg-slate-700');
        btn?.classList.add('bg-emerald-500');
        circle?.classList.add('translate-x-5');
        switchScreen('admin-panel');
    } else {
        switchScreen('feed');
    }
}

function toggleModViewMode() {
    if (!state.isModerator) return;
    const nextModState = !state.modViewActive;
    resetStaffViewModes();
    state.modViewActive = nextModState;

    const btn = document.getElementById('mod-toggle-btn');
    const circle = document.getElementById('mod-toggle-circle');

    if (state.modViewActive) {
        btn?.classList.remove('bg-slate-700');
        btn?.classList.add('bg-amber-500');
        circle?.classList.add('translate-x-5');
        switchScreen('admin-panel');
    } else {
        switchScreen('feed');
    }
}

async function savePolicyDecision(agreed) {
    if (!state.currentUser) return;

    if (state.isDemoMode) {
        const saved = localStorage.getItem('ap_hub_demo_user');
        const userObj = saved ? JSON.parse(saved) : { id: state.currentUser.id, email: state.currentUser.email, username: state.currentProfile?.username || '' };
        userObj.agreed_policy = agreed;
        localStorage.setItem('ap_hub_demo_user', JSON.stringify(userObj));
        if (state.currentProfile) state.currentProfile.agreed_policy = agreed;
        return;
    }

    const fallbackHandle = state.currentProfile?.username || state.currentUser?.user_metadata?.preferred_username || state.currentUser?.email?.split('@')[0] || `user_${state.currentUser.id.slice(0, 5)}`;
    const payload = {
        id: state.currentUser.id,
        username: fallbackHandle,
        agreed_policy: agreed
    };
    if (!state.currentProfile?.created_at) {
        payload.created_at = new Date().toISOString();
    }

    const { error } = await state.supabase.from('profiles').upsert(payload);
    if (error) {
        showPlainError(error.message);
    } else if (state.currentProfile) {
        state.currentProfile.agreed_policy = agreed;
    }
}

function promptPrivacyPolicy(onAgreedCallback) {
    const modal = document.getElementById('privacy-policy-modal');
    const agreeBtn = document.getElementById('policy-agree-btn');
    const disagreeBtn = document.getElementById('policy-disagree-btn');
    if (!modal || !agreeBtn || !disagreeBtn) {
        if (onAgreedCallback) onAgreedCallback();
        return;
    }

    modal.classList.remove('hidden');

    agreeBtn.onclick = async () => {
        agreeBtn.disabled = true;
        disagreeBtn.disabled = true;
        await savePolicyDecision(true);
        modal.classList.add('hidden');
        agreeBtn.disabled = false;
        disagreeBtn.disabled = false;
        showToast('Privacy Policy accepted.', 'success');
        if (onAgreedCallback) await onAgreedCallback();
    };

    disagreeBtn.onclick = async () => {
        agreeBtn.disabled = true;
        disagreeBtn.disabled = true;
        await savePolicyDecision(false);
        modal.classList.add('hidden');
        agreeBtn.disabled = false;
        disagreeBtn.disabled = false;
        showToast('You must agree to the Privacy Policy to use AP Study Hub.', 'error');
        await handleSignOut();
    };
}

async function fetchUserProfile(userId) {
    if (state.isDemoMode) return;
    try {
        const { data } = await state.supabase.from('profiles').select('*').eq('id', userId).maybeSingle();

        if (data && data.username) {
            state.currentProfile = data;
            const proceedToFeed = async () => {
                if (['auth', 'username-setup'].includes(state.activeScreen)) {
                    switchScreen('feed');
                    await loadResources();
                }
                updateNavUI();
            };

            if (!data.agreed_policy) {
                promptPrivacyPolicy(proceedToFeed);
            } else {
                await proceedToFeed();
            }
        } else {
            const fallbackHandle = state.currentUser?.user_metadata?.preferred_username || state.currentUser?.email?.split('@')[0] || `user_${userId.slice(0, 5)}`;
            const createdAt = new Date().toISOString();
            const { error: upsertErr } = await state.supabase.from('profiles').upsert({
                id: userId,
                username: fallbackHandle,
                agreed_policy: false,
                created_at: createdAt
            });

            if (!upsertErr) {
                state.currentProfile = { id: userId, username: fallbackHandle, agreed_policy: false, created_at: createdAt };
                promptPrivacyPolicy(async () => {
                    switchScreen('feed');
                    await loadResources();
                    updateNavUI();
                });
            } else {
                promptPrivacyPolicy(async () => {
                    switchScreen('username-setup');
                    updateNavUI();
                });
            }
        }
    } catch (e) {
        promptPrivacyPolicy(async () => {
            switchScreen('username-setup');
            updateNavUI();
        });
    }
    updateNavUI();
}

function showPlainError(message) {
    const banner = document.getElementById('supabase-error-banner');
    const text = document.getElementById('supabase-error-banner-text');
    if (banner && text) {
        text.textContent = message;
        banner.classList.remove('hidden');
    }
    showToast(message, 'error');
}

function dismissErrorBanner() {
    document.getElementById('supabase-error-banner')?.classList.add('hidden');
}

async function handleSignUp(email, password) {
    if (state.isDemoMode) {
        const newUser = { id: 'user-' + Date.now(), email, username: '', agreed_policy: false };
        state.currentUser = newUser;
        localStorage.setItem('ap_hub_demo_user', JSON.stringify(newUser));
        promptPrivacyPolicy(() => {
            switchScreen('username-setup');
            updateNavUI();
        });
        return;
    }
    state.isNewSignupSession = true;
    const { data, error } = await state.supabase.auth.signUp({ email, password });
    if (error) {
        state.isNewSignupSession = false;
        return showPlainError(error.message);
    }
    if (data.user) {
        state.currentUser = data.user;
        promptPrivacyPolicy(() => {
            switchScreen('username-setup');
            updateNavUI();
        });
    }
}

async function handleSignIn(email, password) {
    if (state.isDemoMode) {
        const savedUser = localStorage.getItem('ap_hub_demo_user');
        let userObj = savedUser ? JSON.parse(savedUser) : { id: 'user-demo', email, username: email.split('@')[0], agreed_policy: false };
        state.currentUser = userObj;
        state.currentProfile = { username: userObj.username, agreed_policy: !!userObj.agreed_policy };
        localStorage.setItem('ap_hub_demo_user', JSON.stringify(userObj));
        loadSavedFileIds();
        await checkUserRoles(userObj.id);
        subscribeToIncomingMessages();
        if (!state.currentProfile.agreed_policy) {
            promptPrivacyPolicy(async () => {
                switchScreen('feed');
                await loadResources();
                updateNavUI();
            });
        } else {
            switchScreen('feed');
            await loadResources();
            updateNavUI();
        }
        return;
    }
    const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
    if (error) return showPlainError(error.message);
    state.currentUser = data.user;
    state.supabase.realtime.setAuth(data.session.access_token);
    loadSavedFileIds();
    await fetchUserProfile(data.user.id);
    await checkUserRoles(data.user.id);
    subscribeToIncomingMessages();
}

async function handleGitHubSignIn() {
    if (state.isDemoMode) {
        const githubUser = { id: 'user-github', email: 'github_student@example.com', username: 'github_student', agreed_policy: false };
        state.currentUser = githubUser;
        state.currentProfile = { username: githubUser.username, agreed_policy: false };
        localStorage.setItem('ap_hub_demo_user', JSON.stringify(githubUser));
        loadSavedFileIds();
        promptPrivacyPolicy(async () => {
            showToast('Signed in with GitHub (Demo Mode)!', 'success');
            switchScreen('feed');
            await loadResources();
            updateNavUI();
        });
        return;
    }

    try {
        showLoading(true, 'Connecting to GitHub...');
        const redirectUrl = window.location.origin + window.location.pathname;
        const { error } = await state.supabase.auth.signInWithOAuth({
            provider: 'github',
            options: { redirectTo: redirectUrl }
        });
        if (error) showPlainError(error.message);
    } catch (err) {
        showPlainError(err.message || 'GitHub login failed.');
    } finally {
        showLoading(false);
    }
}

async function handleSignOut() {
    if (!state.isDemoMode) await state.supabase.auth.signOut();
    localStorage.removeItem('ap_hub_demo_user');
    if (state.realtimeChannel) {
        state.supabase.removeChannel(state.realtimeChannel);
        state.realtimeChannel = null;
    }
    state.currentUser = null;
    state.currentProfile = null;
    state.isAdmin = false;
    state.isModerator = false;
    state.adminViewActive = false;
    state.modViewActive = false;
    state.isNewSignupSession = false;
    switchScreen('auth');
    updateNavUI();
}

async function handleUsernameSetup(username) {
    const trimmed = username.trim().toLowerCase().replace(/^@/, '');
    if (!trimmed || trimmed.length < 3) return showToast('Username must be 3+ chars', 'error');

    if (state.isDemoMode) {
        const agreed = !!state.currentProfile?.agreed_policy;
        state.currentProfile = { username: trimmed, agreed_policy: agreed };
        const saved = localStorage.getItem('ap_hub_demo_user');
        if (saved) {
            const u = JSON.parse(saved);
            u.username = trimmed;
            localStorage.setItem('ap_hub_demo_user', JSON.stringify(u));
        }
        switchScreen('feed');
        await loadResources();
        updateNavUI();
        return;
    }

    const agreed = !!state.currentProfile?.agreed_policy;
    const { error } = await state.supabase.from('profiles').upsert({
        id: state.currentUser.id,
        username: trimmed,
        agreed_policy: agreed,
        created_at: new Date().toISOString()
    });
    if (error) return showPlainError(error.message);

    state.currentProfile = { id: state.currentUser.id, username: trimmed, agreed_policy: agreed };
    switchScreen('feed');
    await loadResources();
    updateNavUI();
}

let resourcesLoadSeq = 0;

async function loadResources() {
    if (state.isDemoMode) {
        state.resources = [...state.demoResources];
        renderAllViews();
        return;
    }

    const loadId = ++resourcesLoadSeq;

    try {
        const { data: resourcesData, error } = await state.supabase.from('resources').select('*').order('created_at', { ascending: false });
        if (error) throw error;

        const { data: profilesData } = await state.supabase.from('profiles').select('id, username');
        const profileMap = {};
        if (profilesData) profilesData.forEach(p => { profileMap[p.id] = p.username; });

        // One batched request for every signed URL (instead of one request per file)
        const urlMap = {};
        const paths = (resourcesData || []).map(r => r.file_path).filter(Boolean);
        if (paths.length) {
            const { data: signedList } = await state.supabase.storage.from(BUCKET_NAME).createSignedUrls(paths, 3600);
            (signedList || []).forEach(entry => { if (entry.signedUrl && entry.path) urlMap[entry.path] = entry.signedUrl; });
        }

        // A newer load started while this one was running: drop this older result
        if (loadId !== resourcesLoadSeq) return;

        state.resources = (resourcesData || []).map(item => ({
            ...item,
            file_url: urlMap[item.file_path] || item.file_url,
            username: item.username || profileMap[item.user_id] || 'AP Student',
            tags: Array.isArray(item.tags) ? item.tags : (item.tags ? item.tags.split(',').map(t => t.trim()) : [])
        }));

        renderAllViews();
    } catch (error) {
        showPlainError(error.message || 'Failed to load resources.');
    }
}

function handleFileSelect(inputElement) {
    const file = inputElement.files[0];
    const nameDisplay = document.getElementById('selected-file-name');
    if (!file) return;
    const fileExt = '.' + file.name.split('.').pop().toLowerCase();
    if (file.size > MAX_FILE_SIZE_BYTES || !ALLOWED_EXTENSIONS.includes(fileExt)) {
        showPlainError('Invalid file or size > 25 MB.');
        inputElement.value = '';
        return;
    }
    if (nameDisplay) nameDisplay.textContent = `${file.name} (${formatBytes(file.size)})`;
}

async function handleResourceUpload({ title, subject, tags, file }) {
    if (!file) return showToast('Please select a file to upload.', 'error');

    const submitBtn = document.getElementById('add-file-submit-btn');
    const progressContainer = document.getElementById('upload-progress-container');
    const progressBar = document.getElementById('upload-progress-bar');
    const progressPercent = document.getElementById('upload-progress-percent');

    const timestamp = Date.now();
    const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
    const filePath = `${state.currentUser?.id || 'demo'}/${timestamp}-${cleanFileName}`;

    if (state.isDemoMode) {
        const newRes = {
            id: 'res-' + timestamp,
            user_id: state.currentUser?.id || 'demo',
            username: state.currentProfile?.username || 'You',
            title: title.trim(),
            subject,
            tags: tags.split(',').map(t => t.trim()),
            file_url: URL.createObjectURL(file),
            file_name: file.name,
            file_size: file.size,
            file_path: filePath,
            created_at: new Date().toISOString()
        };
        state.demoResources.unshift(newRes);
        saveDemoResources();
        state.resources.unshift(newRes);
        resetAddResourceForm();
        switchScreen('feed');
        renderAllViews();
        return;
    }

    try {
        if (submitBtn) submitBtn.disabled = true;
        if (progressContainer) progressContainer.classList.remove('hidden');
        if (progressBar) progressBar.style.width = '0%';
        if (progressPercent) progressPercent.textContent = '0%';

        const { data: sessionData } = await state.supabase.auth.getSession();
        const accessToken = sessionData?.session?.access_token;

        if (!accessToken) throw new Error('User session expired. Please sign in again.');

        const uploadUrl = `${window.SUPABASE_URL}/storage/v1/object/${BUCKET_NAME}/${filePath}`;

        await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', uploadUrl, true);
            xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
            xhr.setRequestHeader('apikey', window.SUPABASE_ANON_KEY);
            xhr.setRequestHeader('x-upsert', 'false');

            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
                    if (progressBar) progressBar.style.width = `${percent}%`;
                    if (progressPercent) progressPercent.textContent = `${percent}%`;
                }
            };

            xhr.onload = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve();
                } else {
                    try {
                        const errJson = JSON.parse(xhr.responseText);
                        reject(new Error(errJson.message || errJson.error || 'Upload failed.'));
                    } catch (e) {
                        reject(new Error(`Upload failed with status ${xhr.status}`));
                    }
                }
            };

            xhr.onerror = () => reject(new Error('Network error during file upload.'));
            xhr.send(file);
        });

        const { data: signedData } = await state.supabase.storage.from(BUCKET_NAME).createSignedUrl(filePath, 3600 * 24 * 365);
        const { data: inserted, error: dbError } = await state.supabase.from('resources').insert({
            user_id: state.currentUser.id,
            username: state.currentProfile?.username || 'AP Student',
            title: title.trim(),
            subject,
            tags: tags.split(',').map(t => t.trim()),
            file_url: signedData?.signedUrl || '',
            file_name: file.name,
            file_size: file.size,
            file_path: filePath,
            created_at: new Date().toISOString()
        }).select().single();

        if (dbError) throw dbError;

        // Show the new file right away from the row the insert returned
        // (same approach as chat messages), instead of waiting for a full re-fetch.
        const newRes = {
            ...inserted,
            file_url: signedData?.signedUrl || inserted.file_url,
            username: inserted.username || state.currentProfile?.username || 'AP Student',
            tags: Array.isArray(inserted.tags) ? inserted.tags : (inserted.tags ? inserted.tags.split(',').map(t => t.trim()) : [])
        };
        state.resources = [newRes, ...state.resources.filter(r => r.id !== newRes.id)];

        showToast('File published successfully!', 'success');
        resetAddResourceForm();
        switchScreen('feed');
        renderAllViews();

        // Reconcile with the server in the background; never let it drop the new file
        loadResources().then(() => {
            if (!state.resources.some(r => r.id === newRes.id)) {
                state.resources = [newRes, ...state.resources];
                renderAllViews();
            }
        });
    } catch (error) {
        showPlainError(error.message || 'Error uploading file.');
    } finally {
        if (submitBtn) submitBtn.disabled = false;
        if (progressContainer) progressContainer.classList.add('hidden');
    }
}

function openEditResourceModal(resourceId) {
    const resource = state.resources.find(r => r.id === resourceId);
    if (!resource) return;

    const isOwner = state.currentUser && (resource.user_id === state.currentUser.id || (state.isDemoMode && resource.username === state.currentProfile?.username));
    if (!isOwner) {
        return showToast('You can only edit your own posts.', 'error');
    }

    const modal = document.getElementById('edit-resource-modal');
    const idInput = document.getElementById('edit-res-id');
    const titleInput = document.getElementById('edit-res-title-input');
    const subjectSelect = document.getElementById('edit-res-subject-select');
    const tagsInput = document.getElementById('edit-res-tags-input');

    if (!modal || !idInput || !titleInput || !subjectSelect || !tagsInput) return;

    idInput.value = resource.id;
    titleInput.value = resource.title || '';
    subjectSelect.value = resource.subject || AP_SUBJECTS[0];
    tagsInput.value = Array.isArray(resource.tags) ? resource.tags.join(', ') : (resource.tags || '');

    modal.classList.remove('hidden');
    titleInput.focus();
}

function closeEditResourceModal() {
    document.getElementById('edit-resource-modal')?.classList.add('hidden');
    document.getElementById('edit-resource-form')?.reset();
}

async function handleEditResourceSubmit() {
    const id = document.getElementById('edit-res-id')?.value;
    const title = document.getElementById('edit-res-title-input')?.value.trim();
    const subject = document.getElementById('edit-res-subject-select')?.value;
    const tagsRaw = document.getElementById('edit-res-tags-input')?.value || '';
    const submitBtn = document.getElementById('edit-res-submit-btn');

    if (!id || !title || !subject) {
        return showToast('Please fill out the title and subject.', 'error');
    }

    const resource = state.resources.find(r => r.id === id);
    const isOwner = resource && state.currentUser && (resource.user_id === state.currentUser.id || (state.isDemoMode && resource.username === state.currentProfile?.username));
    if (!isOwner) {
        return showToast('You can only edit your own posts.', 'error');
    }

    const tags = tagsRaw.split(',').map(t => t.trim()).filter(Boolean);

    if (state.isDemoMode) {
        state.demoResources = state.demoResources.map(r => r.id === id ? { ...r, title, subject, tags } : r);
        saveDemoResources();
        state.resources = state.resources.map(r => r.id === id ? { ...r, title, subject, tags } : r);
        closeEditResourceModal();
        renderAllViews();
        showToast('Post updated!', 'success');
        return;
    }

    try {
        if (submitBtn) submitBtn.disabled = true;
        const { error } = await state.supabase
            .from('resources')
            .update({ title, subject, tags })
            .eq('id', id)
            .eq('user_id', state.currentUser.id);

        if (error) throw error;

        state.resources = state.resources.map(r => r.id === id ? { ...r, title, subject, tags } : r);
        closeEditResourceModal();
        renderAllViews();
        showToast('Post updated successfully!', 'success');
    } catch (error) {
        showPlainError(error.message || 'Failed to update post.');
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

async function handleDeleteResource(resourceId, filePath) {
    if (state.isDemoMode) {
        state.demoResources = state.demoResources.filter(r => r.id !== resourceId);
        saveDemoResources();
        state.resources = state.resources.filter(r => r.id !== resourceId);
        renderAllViews();
        return;
    }
    try {
        await state.supabase.from('resources').delete().eq('id', resourceId);
        if (filePath) await state.supabase.storage.from(BUCKET_NAME).remove([filePath]);
        await loadResources();
    } catch (error) {
        showPlainError(error.message);
    }
}

function getFilteredSearchResults() {
    return state.resources.filter(res => {
        const matchesSubject = state.selectedSubject === 'ALL' || res.subject === state.selectedSubject;
        if (!matchesSubject) return false;

        const q = state.searchQuery.toLowerCase().trim();
        if (!q) return true;

        const keywords = q.split(/[\s,]+/).filter(k => k.length > 0);
        const title = (res.title || '').toLowerCase();
        const subject = (res.subject || '').toLowerCase();
        const fileName = (res.file_name || '').toLowerCase();
        const tagsStr = (res.tags || []).join(' ').toLowerCase();

        return keywords.some(kw => title.includes(kw) || subject.includes(kw) || fileName.includes(kw) || tagsStr.includes(kw));
    });
}

function renderSingleFileCard(item) {
    const isOwner = state.currentUser && (item.user_id === state.currentUser.id || (state.isDemoMode && item.username === state.currentProfile?.username));
    const isStarred = state.savedFileIds.includes(item.id);
    const fileExt = item.file_name ? item.file_name.split('.').pop().toLowerCase() : '';

    let previewHTML = '';
    if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(fileExt)) {
        previewHTML = `<div class="mt-2 overflow-hidden rounded-xl border border-slate-700/60 max-h-40 bg-slate-950 flex items-center justify-center"><img src="${escapeHTML(item.file_url)}" class="max-h-40 w-full object-cover"/></div>`;
    } else if (['mp4', 'webm', 'ogg', 'mov'].includes(fileExt)) {
        previewHTML = `<div class="mt-2 rounded-xl border border-slate-700/60 overflow-hidden bg-slate-950"><video controls class="w-full max-h-40"><source src="${escapeHTML(item.file_url)}"></video></div>`;
    } else if (['mp3', 'wav', 'm4a'].includes(fileExt)) {
        previewHTML = `<div class="mt-2 p-2 rounded-xl bg-slate-950 border border-slate-700/60"><audio controls class="w-full h-8"><source src="${escapeHTML(item.file_url)}"></audio></div>`;
    } else if (fileExt === 'pdf') {
        previewHTML = `<div class="mt-2 p-2.5 rounded-xl bg-slate-950 border border-slate-700/60 flex items-center justify-between text-xs"><span class="text-rose-400 font-semibold"><i class="fa-solid fa-file-pdf"></i> PDF</span><a href="${escapeHTML(item.file_url)}" target="_blank" class="text-xs text-emerald-400 hover:underline">Open tab <i class="fa-solid fa-arrow-up-right-from-square"></i></a></div>`;
    }

    return `
        <div class="bg-slate-800/60 border border-slate-700/60 hover:border-emerald-600/50 rounded-2xl p-4 transition-all flex flex-col justify-between">
            <div>
                <div class="flex items-start justify-between gap-2 mb-2">
                    <span class="text-[11px] font-semibold px-2 py-0.5 bg-cyan-950 text-cyan-300 border border-cyan-800/60 rounded-lg truncate max-w-[150px]">${escapeHTML(item.subject)}</span>
                    <button onclick="toggleStarFile('${item.id}')" class="p-1 rounded-lg border ${isStarred ? 'bg-amber-500/20 text-amber-400 border-amber-500/50' : 'bg-slate-900 text-slate-500 border-slate-700'}"><i class="${isStarred ? 'fa-solid' : 'fa-regular'} fa-star text-xs"></i></button>
                </div>
                <h4 class="text-sm font-semibold text-slate-100 line-clamp-2 mb-1">${escapeHTML(item.title)}</h4>
                <p class="text-[11px] text-slate-400 truncate">${escapeHTML(item.file_name)}</p>
                ${previewHTML}
            </div>
            <div class="pt-3 mt-3 border-t border-slate-700/40 flex items-center justify-between text-xs">
                <span class="truncate font-semibold text-emerald-300">@${escapeHTML(item.username)}</span>
                <div class="flex items-center gap-1.5">
                    <a href="${escapeHTML(item.file_url)}" download="${escapeHTML(item.file_name)}" target="_blank" class="px-2 py-1 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg text-[11px] font-medium"><i class="fa-solid fa-download"></i> Download</a>

                    ${(!isOwner && item.user_id && state.currentUser && item.user_id !== state.currentUser.id) ? `
                        <button type="button" onclick="openReportModal('${item.user_id}')" class="px-2 py-1 bg-rose-950/60 hover:bg-rose-900 text-rose-300 border border-rose-800/60 rounded-lg text-[11px] font-medium">
                            <i class="fa-solid fa-flag mr-1"></i>Report
                        </button>
                    ` : ''}

                    ${isOwner ? `<button type="button" onclick="openEditResourceModal('${item.id}')" title="Edit post" class="p-1 text-cyan-400 hover:bg-cyan-950/60 rounded-lg"><i class="fa-solid fa-pen-to-square"></i></button>` : ''}

                    ${(isOwner || state.isAdmin || state.isModerator) ? `<button onclick="confirmDeleteResource('${item.id}', '${escapeHTML(item.file_path || '')}')" class="p-1 text-rose-400 hover:bg-rose-950/60 rounded-lg"><i class="fa-solid fa-trash-can"></i></button>` : ''}
                </div>
            </div>
        </div>
    `;
}

function renderAllViews() {
    renderHomeView();
    renderSearchView();
    renderCommunityView();
}

function renderHomeView() {
    const savedContainer = document.getElementById('saved-files-container');
    const myFilesContainer = document.getElementById('my-files-container');

    const savedFiles = state.resources.filter(r => state.savedFileIds.includes(r.id));
    document.getElementById('saved-files-count').textContent = `(${savedFiles.length})`;
    if (savedContainer) savedContainer.innerHTML = savedFiles.length ? savedFiles.map(renderSingleFileCard).join('') : '<p class="text-xs text-slate-500 col-span-full py-4 text-center">No saved files.</p>';

    const currentUserId = state.currentUser?.id;
    const myFiles = state.resources.filter(r => currentUserId && (r.user_id === currentUserId || (state.isDemoMode && r.username === state.currentProfile?.username)));
    document.getElementById('my-files-count').textContent = `(${myFiles.length})`;
    if (myFilesContainer) myFilesContainer.innerHTML = myFiles.length ? myFiles.map(renderSingleFileCard).join('') : '<p class="text-xs text-slate-500 col-span-full py-4 text-center">You haven\'t uploaded any files yet.</p>';
}

function renderSearchView() {
    const container = document.getElementById('search-results-container');
    const countEl = document.getElementById('search-results-count');
    if (!container) return;

    const results = getFilteredSearchResults();
    if (countEl) countEl.textContent = `${results.length} file${results.length === 1 ? '' : 's'} found`;

    container.innerHTML = results.length ? results.map(renderSingleFileCard).join('') : '<p class="text-xs text-slate-500 col-span-full py-8 text-center">No files match your search criteria.</p>';
}

function renderCommunityView() {
    const wrapper = document.getElementById('community-subjects-wrapper');
    if (!wrapper) return;

    wrapper.innerHTML = AP_SUBJECTS.map(subj => {
        const subjectFiles = state.resources.filter(r => r.subject === subj).slice(0, 10);
        if (subjectFiles.length === 0) return '';

        return `
            <div class="space-y-3">
                <div class="flex items-center justify-between border-b border-slate-800 pb-2">
                    <h3 class="text-base font-bold text-cyan-300 flex items-center gap-2">
                        <i class="fa-solid fa-book-bookmark text-cyan-500"></i> ${escapeHTML(subj)}
                    </h3>
                    <span class="text-xs text-slate-500">${subjectFiles.length} file${subjectFiles.length === 1 ? '' : 's'}</span>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    ${subjectFiles.map(renderSingleFileCard).join('')}
                </div>
            </div>
        `;
    }).join('') || '<div class="py-12 text-center text-slate-500 text-xs">No community files available yet.</div>';
}

// Screens that live inside the shared staff layout (#screen-staff).
// 'admin-panel' is the staff home (registered users list) for both Admin Mode and Mod Mode.
const STAFF_SCREENS = ['admin-panel', 'reports', 'messages'];

function getHomeLabel() {
    if (state.adminViewActive) return 'Back to Admin Home';
    if (state.modViewActive) return 'Back to Mod Home';
    return 'Back to Home';
}

// Staff modes go to the staff home; everyone else goes to the main feed.
// The only way from staff view to the main user view is the Admin/Mod Mode toggle.
function goHome() {
    if (state.adminViewActive || state.modViewActive) switchScreen('admin-panel');
    else switchScreen('feed');
}

function updateBackButtonLabels() {
    document.querySelectorAll('[data-back-label]').forEach(el => { el.textContent = getHomeLabel(); });
}

function updateStaffShellUI(screenName) {
    const isStaff = state.isAdmin || state.isModerator;
    const title = document.getElementById('staff-sidebar-title');

    if (title) {
        title.textContent = isStaff
            ? (state.adminViewActive ? 'Admin Controls' : 'Mod Controls')
            : 'Messages';
    }

    // Keep staff-only controls hidden when an ordinary user opens the shared
    // messages pane. Admin-only controls retain their original visibility rule.
    document.querySelectorAll('.staff-admin-only').forEach(el => {
        el.classList.toggle('hidden', !isStaff || !state.adminViewActive);
    });

    const reportsNav = document.getElementById('staff-nav-reports');
    if (reportsNav) reportsNav.classList.toggle('hidden', !isStaff);

    const inactive = ['bg-slate-800', 'hover:bg-slate-700', 'text-slate-200', 'border-slate-700'];
    const active = ['bg-emerald-700', 'text-white', 'border-emerald-600'];

    [['staff-nav-reports', 'reports'], ['staff-nav-messages', 'messages']].forEach(([id, name]) => {
        const el = document.getElementById(id);
        if (!el) return;

        const on = screenName === name;

        inactive.forEach(c => el.classList.toggle(c, !on));
        active.forEach(c => el.classList.toggle(c, on));
    });
}

function switchScreen(screenName) {
    // Admin Panel and Reports remain staff-only. The shared Messages pane is
    // available to every signed-in user so recipients can read staff messages.
    if (['admin-panel', 'reports'].includes(screenName) && !state.isAdmin && !state.isModerator) {
        showToast('Access denied: Staff permissions required.', 'error');
        screenName = 'feed';
    }

    if (screenName === 'messages' && !state.currentUser) {
        showToast('Please sign in to view messages.', 'error');
        screenName = 'auth';
    }

    if (screenName === 'feed') {
        resetStaffViewModes();
    }

    state.activeScreen = screenName;
    document.querySelectorAll('.app-screen').forEach(el => el.classList.add('hidden'));
    if (STAFF_SCREENS.includes(screenName)) {
        document.getElementById('screen-staff')?.classList.remove('hidden');
        document.querySelectorAll('.staff-pane').forEach(el => el.classList.add('hidden'));
        document.getElementById(`screen-${screenName}`)?.classList.remove('hidden');
        updateStaffShellUI(screenName);
    } else {
        document.getElementById(`screen-${screenName}`)?.classList.remove('hidden');
    }
    updateBackButtonLabels();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    updateNavUI();

    if (screenName === 'admin-panel') loadAdminPanelData();
    if (screenName === 'reports') loadUnresolvedReports();
    if (screenName === 'messages') loadMessagesScreen();
}

function updateNavUI() {
    const navSection = document.getElementById('user-nav-section');
    if (['auth', 'username-setup'].includes(state.activeScreen) || !state.currentUser) {
        navSection?.classList.add('hidden');
    } else {
        navSection?.classList.remove('hidden');
        navSection?.classList.add('flex');
        document.getElementById('top-username-display').textContent = `@${state.currentProfile?.username || ''}`;
        document.getElementById('user-email-display').textContent = state.currentUser?.email || '';
    }
    
    // Add an Inbox entry to the existing user navigation without requiring
    // an index.html edit. The button is created only once.
    if (navSection && !document.getElementById('user-messages-btn')) {
        const inboxButton = document.createElement('button');
        inboxButton.id = 'user-messages-btn';
        inboxButton.type = 'button';
        inboxButton.className = 'inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors';
        inboxButton.innerHTML = '<i class="fa-solid fa-inbox" aria-hidden="true"></i><span>Inbox</span>';
        inboxButton.addEventListener('click', () => switchScreen('messages'));
        navSection.appendChild(inboxButton);
    }

    const inboxButton = document.getElementById('user-messages-btn');
    if (inboxButton) {
        inboxButton.classList.toggle('hidden', !state.currentUser || ['auth', 'username-setup'].includes(state.activeScreen));

        const isActive = state.activeScreen === 'messages';
        inboxButton.classList.toggle('bg-emerald-700', isActive);
        inboxButton.classList.toggle('border-emerald-600', isActive);
        inboxButton.classList.toggle('text-white', isActive);
    }
}

function setupEventListeners() {
    document.getElementById('signin-btn')?.addEventListener('click', () => handleSignIn(document.getElementById('auth-email').value, document.getElementById('auth-password').value));
    document.getElementById('signup-btn')?.addEventListener('click', () => handleSignUp(document.getElementById('auth-email').value, document.getElementById('auth-password').value));
    document.getElementById('github-signin-btn')?.addEventListener('click', handleGitHubSignIn);
    document.getElementById('username-form')?.addEventListener('submit', (e) => { e.preventDefault(); handleUsernameSetup(document.getElementById('setup-username-input').value); });
    document.getElementById('signout-btn')?.addEventListener('click', handleSignOut);

    document.getElementById('dedicated-search-input')?.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        renderSearchView();
    });

    document.getElementById('add-resource-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleResourceUpload({
            title: document.getElementById('res-title-input').value,
            subject: document.getElementById('res-subject-select').value,
            tags: document.getElementById('res-tags-input').value,
            file: document.getElementById('res-file-input').files[0]
        });
    });

    document.getElementById('edit-resource-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleEditResourceSubmit();
    });

    document.getElementById('msg-input')?.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            sendChatMessage();
        }
    });
    
    document.getElementById('report-user-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        submitUserReport();
    });

    document.getElementById('report-cancel-btn')?.addEventListener('click', closeReportModal);

    document.getElementById('ai-chat-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleAiChatSubmit();
    });

    populateSubjectFilters();
}

function populateSubjectFilters() {
    const container = document.getElementById('subject-pills-container');
    const selectDropdown = document.getElementById('res-subject-select');
    const editSelectDropdown = document.getElementById('edit-res-subject-select');

    if (selectDropdown) selectDropdown.innerHTML = AP_SUBJECTS.map(s => `<option value="${s}">${s}</option>`).join('');
    if (editSelectDropdown) editSelectDropdown.innerHTML = AP_SUBJECTS.map(s => `<option value="${s}">${s}</option>`).join('');

    if (container) {
        const allSubjects = ['ALL', ...AP_SUBJECTS];
        container.innerHTML = allSubjects.map(subj => `
            <button onclick="filterBySubject('${subj}')" class="px-3 py-1.5 text-xs font-medium rounded-xl transition-all border ${
                state.selectedSubject === subj ? 'bg-emerald-700 text-white border-emerald-600 shadow-md' : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500'
            }">
                ${subj === 'ALL' ? 'All Subjects' : subj}
            </button>
        `).join('');
    }
}

function filterBySubject(subj) {
    state.selectedSubject = subj;
    populateSubjectFilters();
    renderSearchView();
}

function resetAddResourceForm() {
    const form = document.getElementById('add-resource-form');
    if (form) form.reset();
    const nameDisplay = document.getElementById('selected-file-name');
    if (nameDisplay) nameDisplay.textContent = 'No file chosen';
    const progressContainer = document.getElementById('upload-progress-container');
    if (progressContainer) progressContainer.classList.add('hidden');
}

function showToast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `px-4 py-3 rounded-xl border bg-slate-900 text-xs font-medium text-slate-100 shadow-xl opacity-90 transition-all duration-300`;
    toast.textContent = msg;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
}

function confirmDeleteResource(id, filePath) {
    const modal = document.getElementById('confirm-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    document.getElementById('confirm-action-btn').onclick = async () => { modal.classList.add('hidden'); await handleDeleteResource(id, filePath); };
    document.getElementById('cancel-action-btn').onclick = () => modal.classList.add('hidden');
}

function showLoading(isLoading, text = 'Processing...') {
    const spinner = document.getElementById('loading-overlay');
    const loadingText = document.getElementById('loading-text');
    if (!spinner) return;
    if (isLoading) {
        if (loadingText) loadingText.textContent = text;
        spinner.classList.remove('hidden');
    } else {
        spinner.classList.add('hidden');
    }
}

function formatBytes(bytes) {
    if (!bytes) return '0 Bytes';
    const k = 1024, sizes = ['Bytes', 'KB', 'MB', 'GB'], i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function escapeHTML(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ==========================================================================
   Admin Panel & Moderation Communications Logic
   ========================================================================== */

async function loadAdminPanelData() {
    const tbody = document.getElementById('admin-users-table-body');
    const countEl = document.getElementById('admin-user-count');
    if (!tbody) return;

    if (state.isDemoMode) {
        if (countEl) countEl.textContent = 'Total users: 2 (Demo Mode)';
        tbody.innerHTML = `
            <tr>
                <td class="p-3 font-mono text-[11px]">user-demo</td>
                <td class="p-3 font-semibold">@${escapeHTML(state.currentProfile?.username || 'demo')}</td>
                <td class="p-3">Gauss_Law_FRQ_Solutions.pdf</td>
                <td class="p-3"><span class="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800">No</span></td>
                <td class="p-3"><button class="px-2 py-1 bg-slate-800 text-slate-400 rounded cursor-not-allowed">Admin</button></td>
            </tr>
        `;
        return;
    }

    try {
        const { data: users, error: userErr } = await state.supabase.from('profiles').select('*');
        if (userErr) throw userErr;

        const { data: resources } = await state.supabase.from('resources').select('id, user_id, file_name');
        const { data: reports } = await state.supabase.from('reports').select('target_user_id, status').eq('status', 'unresolved');

        const reportedUserIds = new Set((reports || []).map(r => r.target_user_id));

        if (countEl) countEl.textContent = `Total users: ${users.length}`;

        tbody.innerHTML = users.map(u => {
            const userFiles = (resources || []).filter(r => r.user_id === u.id).map(r => r.file_name).join(', ') || 'No files';
            const isFlagged = reportedUserIds.has(u.id);

            return `
                <tr>
                    <td class="p-3 font-mono text-[10px] text-slate-400">${u.id}</td>
                    <td class="p-3 font-semibold text-slate-200">@${escapeHTML(u.username || 'User')}</td>
                    <td class="p-3 truncate max-w-xs text-slate-400" title="${escapeHTML(userFiles)}">${escapeHTML(userFiles)}</td>
                    <td class="p-3">
                        <span class="px-2 py-0.5 rounded text-[10px] font-semibold ${isFlagged ? 'bg-rose-950 text-rose-400 border border-rose-800' : 'bg-emerald-950 text-emerald-400 border border-emerald-800'}">
                            ${isFlagged ? 'Yes (Flagged)' : 'No'}
                        </span>
                    </td>
                    <td class="p-3 flex items-center gap-1.5">
                        <button onclick="openChatWithUser('${u.id}')" class="px-2 py-1 bg-emerald-700/20 hover:bg-emerald-700 text-emerald-300 border border-emerald-700/60 rounded text-[11px]"><i class="fa-solid fa-comment mr-1"></i> Message</button>
                        ${state.adminViewActive ? `<button onclick="banUserAction('${u.id}')" class="px-2 py-1 bg-rose-600/20 hover:bg-rose-600 text-rose-300 border border-rose-700/60 rounded text-[11px]">Ban</button>` : ''}
                    </td>
                </tr>
            `;
        }).join('') || '<tr><td colspan="5" class="p-4 text-center text-slate-500">No users found.</td></tr>';

    } catch (err) {
        showPlainError(err.message || 'Failed to load registered users.');
    }
}

function openAddModeratorModal() {
    document.getElementById('add-mod-modal')?.classList.remove('hidden');
}

function closeAddModeratorModal() {
    document.getElementById('add-mod-modal')?.classList.add('hidden');
}

async function submitAddModerator() {
    const input = document.getElementById('add-mod-userid-input');
    const userId = input ? input.value.trim() : '';
    if (!userId) return showToast('Please enter a User ID', 'error');

    if (state.isDemoMode) {
        showToast('Moderator added (Demo Mode)!', 'success');
        closeAddModeratorModal();
        return;
    }

    try {
        const { error } = await state.supabase.from('moderators').insert({ user_id: userId });
        if (error) throw error;
        showToast('Moderator added successfully!', 'success');
        closeAddModeratorModal();
    } catch (err) {
        showPlainError(err.message || 'Failed to add moderator.');
    }
}

async function banUserAction(userId) {
    if (!confirm('Are you sure you want to ban/delete this user profile?')) return;
    if (state.isDemoMode) {
        showToast('User banned (Demo Mode)!', 'info');
        return;
    }

    try {
        const { error } = await state.supabase.from('profiles').delete().eq('id', userId);
        if (error) throw error;
        showToast('User profile deleted.', 'success');
        await loadAdminPanelData();
    } catch (err) {
        showPlainError(err.message || 'Failed to delete user.');
    }
}

async function loadUnresolvedReports() {
    const container = document.getElementById('reports-list-container');
    if (!container) return;

    if (state.isDemoMode) {
        container.innerHTML = '<div class="p-4 bg-slate-950 rounded-xl text-xs text-slate-400">Demo Mode: No unresolved reports available.</div>';
        return;
    }

    try {
        const { data: reports, error } = await state.supabase.from('reports').select('*').eq('status', 'unresolved');
        if (error) throw error;

        container.innerHTML = (reports || []).map(r => `
            <div class="p-3 bg-slate-950 border border-slate-800 rounded-xl flex items-center justify-between text-xs">
                <div>
                    <span class="font-bold text-rose-400">Target User:</span> ${r.target_user_id}
                    <p class="text-slate-400 mt-1">Reason: ${escapeHTML(r.reason)}</p>
                </div>
                <div class="flex items-center gap-2">
                    <button onclick="openChatWithUser('${r.target_user_id}')" class="px-3 py-1 bg-slate-800 text-slate-300 rounded-lg">Message</button>
                    <button onclick="resolveReport('${r.id}')" class="px-3 py-1 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg">Resolve</button>
                </div>
            </div>
        `).join('') || '<p class="text-xs text-slate-500 py-4 text-center">No unresolved reports.</p>';

    } catch (err) {
        showPlainError(err.message || 'Failed to load unresolved reports.');
    }
}

function openReportModal(targetUserId) {
    if (!state.currentUser) {
        return showToast('Please sign in to report a user.', 'error');
    }

    if (!targetUserId || targetUserId === state.currentUser.id) {
        return showToast('You cannot report your own account.', 'error');
    }

    const modal = document.getElementById('report-user-modal');
    const targetInput = document.getElementById('report-target-user-id');
    const reasonInput = document.getElementById('report-reason-input');
    const targetLabel = document.getElementById('report-target-label');

    if (!modal || !targetInput || !reasonInput || !targetLabel) {
        return showToast('Report form is unavailable.', 'error');
    }

    const resource = state.resources.find(r => r.user_id === targetUserId);
    const username = resource?.username || 'this user';

    targetInput.value = targetUserId;
    targetLabel.textContent = `You are reporting @${username}.`;
    reasonInput.value = '';

    modal.classList.remove('hidden');
    reasonInput.focus();
}


function closeReportModal() {
    document.getElementById('report-user-modal')?.classList.add('hidden');
    document.getElementById('report-user-form')?.reset();
}


async function submitUserReport() {
    const targetUserId = document.getElementById('report-target-user-id')?.value;
    const reason = document.getElementById('report-reason-input')?.value.trim();
    const submitBtn = document.getElementById('report-submit-btn');

    if (!state.currentUser) {
        return showToast('Please sign in first.', 'error');
    }

    if (state.isDemoMode) {
        return showToast('Reporting requires a connected Supabase account.', 'error');
    }

    if (!targetUserId || targetUserId === state.currentUser.id) {
        return showToast('Invalid report target.', 'error');
    }

    if (!reason || reason.length < 5) {
        return showToast('Please provide a reason for your report.', 'error');
    }

    try {
        if (submitBtn) submitBtn.disabled = true;

        const { error } = await state.supabase
            .from('reports')
            .insert({
                reporter_id: state.currentUser.id,
                target_user_id: targetUserId,
                reason: reason
            });

        if (error) throw error;

        closeReportModal();
        showToast('Report submitted successfully.', 'success');

    } catch (err) {
        showPlainError(err.message || 'Failed to submit report.');
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

async function resolveReport(reportId) {
    try {
        const { error } = await state.supabase.from('reports').update({ status: 'resolved' }).eq('id', reportId);
        if (error) throw error;
        showToast('Report resolved.', 'success');
        await loadUnresolvedReports();
    } catch (err) {
        showPlainError(err.message);
    }
}

function openChatWithUser(userId) {
    state.selectedChatUserId = userId;
    switchScreen('messages');
}

async function loadMessagesScreen() {
    const listEl = document.getElementById('msg-users-list');
    if (!listEl) return;

    if (state.isDemoMode) {
        state.allProfilesCache = [{ id: 'user-deal', username: 'Mr. Deal' }];
        renderUsersListInMessages(state.allProfilesCache);
        if (state.selectedChatUserId) renderMessageHistory();
        return;
    }

    try {
        const { data: profiles } = await state.supabase.from('profiles').select('id, username');
        state.allProfilesCache = profiles || [];
        renderUsersListInMessages(state.allProfilesCache);

        if (state.selectedChatUserId) {
            renderMessageHistory();
        }
    } catch (err) {
        showPlainError(err.message);
    }
}

function renderUsersListInMessages(profiles) {
    const listEl = document.getElementById('msg-users-list');
    if (!listEl) return;

    listEl.innerHTML = (profiles || []).map(p => `
        <div onclick="selectChatUser('${p.id}')" class="p-2 text-xs rounded-lg cursor-pointer flex items-center justify-between transition-colors ${state.selectedChatUserId === p.id ? 'bg-emerald-700 text-white font-semibold' : 'text-slate-300 hover:bg-slate-800'}">
            <span>@${escapeHTML(p.username || 'User')}</span>
        </div>
    `).join('') || '<p class="text-xs text-slate-500">No matching users found.</p>';
}

function filterMessageUsersList(searchTerm) {
    const term = searchTerm.toLowerCase().trim();
    if (!term) {
        renderUsersListInMessages(state.allProfilesCache);
        return;
    }
    const filtered = state.allProfilesCache.filter(p => (p.username || '').toLowerCase().includes(term));
    renderUsersListInMessages(filtered);
}

function selectChatUser(userId) {
    state.selectedChatUserId = userId;
    renderUsersListInMessages(state.allProfilesCache);
    renderMessageHistory();
}

/* ==========================================================================
   Live Chat (Supabase Realtime - no server-side streaming required)
   ========================================================================== */

function messageBubbleHTML(m) {
    const isMe = m.sender_id === state.currentUser.id;
    return `
        <div data-msg-id="${escapeHTML(m.id)}" class="flex ${isMe ? 'justify-end' : 'justify-start'}">
            <div class="max-w-xs px-3 py-2 rounded-xl text-xs ${isMe ? 'bg-emerald-700 text-white' : 'bg-slate-800 text-slate-200'}">
                ${escapeHTML(m.content)}
            </div>
        </div>`;
}

async function renderMessageHistory() {
    const historyEl = document.getElementById('msg-history-container');
    if (!historyEl || !state.selectedChatUserId) return;

    if (state.isDemoMode) {
        historyEl.innerHTML = `<div class="p-2 bg-emerald-900/40 rounded-xl text-xs text-emerald-200">Hello staff! Please check the physics notes.</div>`;
        return;
    }

    const peerId = state.selectedChatUserId;
    const me = state.currentUser.id;

    try {
        const { data: messages, error } = await state.supabase
            .from('messages')
            .select('*')
            .or(`and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`)
            .order('created_at', { ascending: true });
        if (error) throw error;

        if (peerId !== state.selectedChatUserId) return; // user switched chats mid-load

        historyEl.innerHTML = (messages || []).map(messageBubbleHTML).join('')
            || '<p class="no-msgs text-xs text-slate-500 text-center py-6">No messages yet. Say hello!</p>';
        historyEl.scrollTop = historyEl.scrollHeight;
    } catch (err) {
        showPlainError(err.message);
    }
}

function appendLiveMessage(m) {
    if (state.activeScreen !== 'messages' || !state.selectedChatUserId) return;

    const me = state.currentUser.id;
    const peer = state.selectedChatUserId;
    const inThread =
        (m.sender_id === me && m.receiver_id === peer) ||
        (m.sender_id === peer && m.receiver_id === me);
    if (!inThread) return;

    const historyEl = document.getElementById('msg-history-container');
    if (!historyEl || historyEl.querySelector(`[data-msg-id="${m.id}"]`)) return; // dedupe

    historyEl.querySelector('.no-msgs')?.remove();
    historyEl.insertAdjacentHTML('beforeend', messageBubbleHTML(m));
    historyEl.scrollTop = historyEl.scrollHeight;
}

async function sendChatMessage() {
    const input = document.getElementById('msg-input');
    const content = input ? input.value.trim() : '';
    if (!content || !state.selectedChatUserId) return;

    if (state.isDemoMode) {
        input.value = '';
        renderMessageHistory();
        return;
    }

    try {
        console.time('insert');   // start timer
        const { data, error } = await state.supabase
            .from('messages')
            .insert({
                sender_id: state.currentUser.id,
                receiver_id: state.selectedChatUserId,
                content
            })
            .select()
            .single();
        console.timeEnd('insert'); // stop timer, prints "insert: 123ms" to the console

        if (error) throw error;
        input.value = '';
        appendLiveMessage(data);   // show instantly; dedupe ignores the Realtime echo
    } catch (err) {
        showPlainError(err.message);
    }
}

/* ==========================================================================
   AI Study Hub Assistant (Supabase Edge Function + Local File Browser)
   ========================================================================== */

const AI_SYSTEM_GUIDE = `
You are the built-in AI Assistant for AP Study Resource Hub.
Be concise, friendly, and directly helpful, strictly following the verified role permissions provided by the server.

ACCOUNT NAVIGATION & PRIVACY:
- Sign-In & Onboarding: Supports Email + Password (8+ chars, uppercase, lowercase, number) or GitHub OAuth. First-time users must agree to the Privacy Policy and set a unique @username handle.
- Account Suspension / Bans: Repeated or severe violations of community rules result in review by staff and account suspension or profile deletion by an Admin. Users with questions about a warning, flag, or suspension can check their Inbox for staff messages or message a staff member directly.
`.trim();

function initAiChatbot() {
    if (state.aiChatMessages.length === 0) {
        state.aiChatMessages = [{
            role: 'model',
            text: 'Hi! I am the AP Study Hub Assistant. I can help you find study files in the app, explain how uploading/searching works, or guide you through account features available to your role.'
        }];
    }
    renderAiChatMessages();
}

function toggleAiChatbot(forceState) {
    state.aiChatOpen = typeof forceState === 'boolean' ? forceState : !state.aiChatOpen;
    const drawer = document.getElementById('ai-chatbot-drawer');
    const toggleBtn = document.getElementById('ai-chatbot-toggle');
    if (!drawer || !toggleBtn) return;

    drawer.classList.toggle('hidden', !state.aiChatOpen);
    toggleBtn.classList.toggle('hidden', state.aiChatOpen);

    if (state.aiChatOpen) {
        renderAiChatMessages();
        document.getElementById('ai-chat-input')?.focus();
    }
}

function clearAiChatHistory() {
    state.aiChatMessages = [{
        role: 'model',
        text: 'Conversation cleared. How can I help you navigate AP Study Hub or find study files?'
    }];
    renderAiChatMessages();
}

function sendAiQuickPrompt(promptText) {
    const input = document.getElementById('ai-chat-input');
    if (!input) return;
    input.value = promptText;
    handleAiChatSubmit();
}

function buildAppFileCatalogContext(userQuery) {
    const files = state.resources || [];
    if (!files.length) {
        return 'APP FILE CATALOG: No files are currently loaded in the session (user may not be signed in yet, or no files have been uploaded).';
    }

    const q = (userQuery || '').toLowerCase();
    const keywords = q.split(/[^a-z0-9]+/).filter(w => w.length > 2);

    const scored = files.map(f => {
        const haystack = `${f.title} ${f.subject} ${f.file_name} ${(f.tags || []).join(' ')} ${f.username}`.toLowerCase();
        const score = keywords.reduce((acc, kw) => acc + (haystack.includes(kw) ? 1 : 0), 0);
        return { file: f, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const topMatches = scored.slice(0, 25).map(({ file: f }) => ({
        id: f.id,
        title: f.title,
        subject: f.subject,
        tags: f.tags || [],
        file_name: f.file_name,
        uploaded_by: `@${f.username}`,
        is_saved_by_user: state.savedFileIds.includes(f.id)
    }));

    return `APP FILE CATALOG (${files.length} total files available; showing top ${topMatches.length} relevant files):\n${JSON.stringify(topMatches, null, 2)}`;
}

function formatAiMessageText(rawText) {
    let safe = escapeHTML(rawText);
    safe = safe.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/\*(.+?)\*/g, '<em>$1</em>');
    return safe.replace(/\n/g, '<br>');
}

function renderAiChatMessages() {
    const container = document.getElementById('ai-chat-messages');
    if (!container) return;

    container.innerHTML = state.aiChatMessages.map(msg => {
        const isUser = msg.role === 'user';
        const formattedText = formatAiMessageText(msg.text);

        let filesHTML = '';
        if (!isUser && Array.isArray(msg.matchedFiles) && msg.matchedFiles.length > 0) {
            filesHTML = `
                <div class="mt-2.5 pt-2 border-t border-slate-700/70 space-y-1.5">
                    <p class="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">Matching App Files</p>
                    ${msg.matchedFiles.map(f => `
                        <div class="p-2 rounded-xl bg-slate-900/90 border border-slate-700/80 flex items-center justify-between gap-2">
                            <div class="min-w-0">
                                <p class="font-semibold text-slate-100 truncate">${escapeHTML(f.title)}</p>
                                <p class="text-[10px] text-cyan-300 truncate">${escapeHTML(f.subject)} • @${escapeHTML(f.username)}</p>
                            </div>
                            <button type="button" onclick="openResourceFromAi('${escapeHTML(f.title)}')" class="shrink-0 px-2 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-[10px] font-semibold">
                                View
                            </button>
                        </div>
                    `).join('')}
                </div>
            `;
        }

        return `
            <div class="flex ${isUser ? 'justify-end' : 'justify-start'}">
                <div class="max-w-[88%] px-3.5 py-2.5 rounded-2xl leading-relaxed ${
                    isUser
                        ? 'bg-emerald-700 text-white rounded-br-sm'
                        : 'bg-slate-800/90 text-slate-200 border border-slate-700/70 rounded-bl-sm'
                }">
                    <div>${formattedText}</div>
                    ${filesHTML}
                </div>
            </div>
        `;
    }).join('');

    if (state.aiChatBusy) {
        container.innerHTML += `
            <div class="flex justify-start">
                <div class="px-3.5 py-2.5 rounded-2xl bg-slate-800/90 border border-slate-700/70 text-slate-400 flex items-center gap-2">
                    <i class="fa-solid fa-circle-notch fa-spin text-emerald-400"></i>
                    <span>Thinking...</span>
                </div>
            </div>
        `;
    }

    container.scrollTop = container.scrollHeight;
}

function openResourceFromAi(titleQuery) {
    if (!state.currentUser) {
        showToast('Sign in first to browse and download files.', 'info');
        return;
    }
    state.searchQuery = titleQuery;
    state.selectedSubject = 'ALL';
    const searchInput = document.getElementById('dedicated-search-input');
    if (searchInput) searchInput.value = titleQuery;
    populateSubjectFilters();
    switchScreen('search');
    renderSearchView();
}

function findMatchingAppFilesForDisplay(userText) {
    const q = (userText || '').toLowerCase();
    const fileIntent = /(find|search|file|pdf|note|frq|physics|calc|chem|bio|history|stats|econ|cs|resource|study|download)/i.test(q);
    if (!fileIntent || !state.resources.length) return [];

    const stopWords = new Set(['find', 'search', 'file', 'files', 'the', 'for', 'and', 'with', 'app', 'any', 'show', 'me', 'in']);
    const keywords = q.split(/[^a-z0-9]+/).filter(w => w.length > 2 && !stopWords.has(w));
    if (!keywords.length) return state.resources.slice(0, 3);

    return state.resources
        .filter(r => {
            const hay = `${r.title} ${r.subject} ${r.file_name} ${(r.tags || []).join(' ')}`.toLowerCase();
            return keywords.some(kw => hay.includes(kw));
        })
        .slice(0, 4);
}

async function handleAiChatSubmit() {
    const input = document.getElementById('ai-chat-input');
    const sendBtn = document.getElementById('ai-chat-send-btn');
    const prompt = input ? input.value.trim() : '';
    if (!prompt || state.aiChatBusy) return;

    input.value = '';
    state.aiChatMessages.push({ role: 'user', text: prompt });
    state.aiChatBusy = true;
    if (sendBtn) sendBtn.disabled = true;
    renderAiChatMessages();

    const matchedFiles = findMatchingAppFilesForDisplay(prompt);

    try {
        const replyText = await requestAiAssistantReply(prompt);
        state.aiChatMessages.push({
            role: 'model',
            text: replyText,
            matchedFiles
        });
    } catch (err) {
        state.aiChatMessages.push({
            role: 'model',
            text: `I couldn't reach the AI Edge Function (${err.message}). Make sure your Supabase Edge Function "ai-integration" is deployed with your Anthropic secret key ("build_with_ai_key").`
        });
    } finally {
        state.aiChatBusy = false;
        if (sendBtn) sendBtn.disabled = false;
        renderAiChatMessages();
    }
}

async function requestAiAssistantReply(latestUserPrompt) {
    // Ensure files are loaded if user is signed in and resources haven't been fetched yet
    if (state.currentUser && state.resources.length === 0 && !state.isDemoMode && state.supabase) {
        await loadResources();
    }

    const userContext = state.currentUser
        ? `CURRENT SESSION: Signed in as @${state.currentProfile?.username || 'student'} (Active Screen: ${state.activeScreen}).`
        : 'CURRENT SESSION: Not signed in (currently on Auth screen).';

    const catalogContext = buildAppFileCatalogContext(latestUserPrompt);
    const systemInstruction = `${AI_SYSTEM_GUIDE}\n\n${userContext}\n\n${catalogContext}`;

    // Send recent conversation turns (excluding the initial static greeting)
    const conversationHistory = state.aiChatMessages
        .slice(1)
        .slice(-10)
        .map(m => ({
            role: m.role === 'user' ? 'user' : 'model',
            text: m.text
        }));

    if (state.supabase && !state.isDemoMode) {
        const { data, error } = await state.supabase.functions.invoke('ai-integration', {
            body: {
                systemInstruction,
                messages: conversationHistory
            }
        });
        if (error) {
            let detailedMessage = error.message || 'Edge Function error';
            if (error.context && typeof error.context.json === 'function') {
                try {
                    const errBody = await error.context.json();
                    if (errBody?.error) detailedMessage = errBody.error;
                } catch (_) { /* ignore parse errors */ }
            }
            throw new Error(detailedMessage);
        }
        if (data?.error) throw new Error(data.error);
        if (data?.reply) return data.reply;
    }

    // Fallback for Demo Mode when Supabase is not configured
    const matches = findMatchingAppFilesForDisplay(latestUserPrompt);
    if (matches.length > 0) {
        return `Demo Mode is active. I found ${matches.length} matching file(s) in the app catalog below. Click "View" on any card to open it in Search.`;
    }
    return 'Demo Mode is active. Connect your Supabase project and deploy the "ai-integration" Edge Function with your Anthropic secret key ("build_with_ai_key") to enable live AI responses.';
}