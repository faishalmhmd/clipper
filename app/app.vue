<script setup>
import { ref, computed, onMounted } from 'vue'
import { toast } from 'vue-sonner'

const file = ref(null)
const status = ref('idle') // idle, uploading, done, error
const progress = ref(0)
const statusLog = ref('')
const transcript = ref('')
const errorMessage = ref('')
const dropActive = ref(false)

// Topic extraction state
const topics = ref([])
const topicStatus = ref('idle') // idle, loading, done, error
const showTranscript = ref(false)

const galleryFiles = ref([]) // { file, id, name, url, serverId }
const galleryInput = ref(null)
const blankLast5 = ref(false)

const segments = ref([])
const cinematicGroups = ref([])
const speakerTrack = ref([])
const dominantSpeaker = ref(null)
const vadSegments = ref([])
const videoId = ref('')
const isProcessing = ref(false)
const processedVideoUrl = ref('')
const musicFile = ref(null)
const musicId = ref('')

// Subtitle & Filter Settings
const subtitleSize = ref(120)
const subtitleColor = ref('#FFFFFF')
const subtitleStyle = ref('cinematic') 
const selectedEffect = ref('none')
const showEditModal = ref(false)
const editingTopic = ref(null)

const segmentsToEdit = computed(() => {
  if (!editingTopic.value) return segments.value
  const { start, end } = editingTopic.value
  return segments.value.filter(s => {
    const sStart = s.timestamp[0]
    return sStart >= start - 1 && sStart <= end + 1
  })
})

const openGlobalEditModal = () => {
  editingTopic.value = null
  showEditModal.value = true
}

const openTopicEditModal = (topic) => {
  editingTopic.value = topic
  showEditModal.value = true
}

const subtitleStylesList = [
  { id: 'cinematic', name: 'Cinematic Progressive' },
  { id: 'karaoke', name: 'Karaoke Center' },
  { id: 'bottom', name: 'Classic Bottom' },
  { id: 'dynamic', name: 'Dynamic Word Pop' }
]

const effectsList = [
  { id: 'none', name: 'Normal', icon: 'M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z' },
  { id: 'overlay_retro', name: 'Old Film', icon: 'M7 4v16M17 4v16M3 8h4m10 0h4M3 12h18M3 16h4m10 0h4M4 20h16a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v14a1 1 0 001 1z' },
  { id: 'vhs', name: 'VHS Glitch', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
  { id: 'jitter', name: 'Shake', icon: 'M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2' }
]

const stylesList = [
  { id: 'cinematic', name: 'Cinematic', desc: 'Progressive word stacking like Netflix' },
  { id: 'karaoke', name: 'Karaoke', desc: 'Classic center highlight' },
  { id: 'dynamic', name: 'Dynamic', desc: 'Randomized modern pop' },
  { id: 'bottom', name: 'Standard', desc: 'Static bottom center' }
]

const updateSegmentText = (index, newText) => {
  segments.value[index].text = newText
}

const onGalleryChange = (e) => {
  const files = Array.from(e.target.files)
  files.forEach(file => {
    const id = Math.random().toString(36).substring(7)
    galleryFiles.value.push({
      file,
      id,
      name: file.name,
      url: URL.createObjectURL(file)
    })
  })
}

const removeGalleryFile = (id) => {
  const idx = galleryFiles.value.findIndex(f => f.id === id)
  if (idx > -1) {
    URL.revokeObjectURL(galleryFiles.value[idx].url)
    galleryFiles.value.splice(idx, 1)
  }
}

// Real-time Progress via WebSockets
const currentTaskId = ref('')
let ws = null

const connectWS = () => {
  if (ws) return
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  ws = new WebSocket(`${protocol}//${window.location.host}/api/ws`)
  
  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data)
      if (data.taskId === currentTaskId.value) {
        progress.value = data.progress
        if (data.status) statusLog.value = data.status
      }
    } catch (e) {
      console.error('WS Error:', e)
    }
  }

  ws.onclose = () => {
    ws = null
    // Reconnect after 3 seconds if needed
    setTimeout(connectWS, 3000)
  }
}

onMounted(() => {
  connectWS()
})

const onFileChange = (e) => {
  const selected = e.target.files[0]
  if (selected && selected.type.startsWith('video/')) {
    file.value = selected
    processedVideoUrl.value = ''
  } else {
    toast.error('Silakan pilih file video yang valid.')
  }
}

const onMusicChange = (e) => {
  const selected = e.target.files[0]
  if (selected && selected.type.startsWith('audio/')) {
    musicFile.value = selected
  } else {
    toast.error('Silakan pilih file audio yang valid.')
  }
}

const onDrop = (e) => {
  dropActive.value = false
  const selected = e.dataTransfer.files[0]
  if (selected && selected.type.startsWith('video/')) {
    file.value = selected
  } else {
    toast.error('Hanya file video yang diizinkan.')
  }
}

const uploadVideo = async () => {
  if (!file.value) return

  status.value = 'uploading'
  progress.value = 0
  transcript.value = ''
  segments.value = []
  videoId.value = ''
  musicId.value = ''
  errorMessage.value = ''
  topics.value = []
  topicStatus.value = 'idle'
  processedVideoUrl.value = ''
  statusLog.value = 'Memulai proses...'

  const formData = new FormData()
  const taskId = 'task_' + Math.random().toString(36).substring(2, 11)
  currentTaskId.value = taskId
  formData.append('video', file.value)
  formData.append('taskId', taskId)
  if (musicFile.value) {
    formData.append('music', musicFile.value)
  }
  if (galleryFiles.value.length > 0) {
    galleryFiles.value.forEach(gf => {
      formData.append('gallery', gf.file)
    })
  }

  try {
    const xhr = new XMLHttpRequest()
    const result = await new Promise((resolve, reject) => {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) {
          // While uploading, we use the XHR progress
          // Once uploaded, the polling takes over for Whisper progress
          const uploadProgress = Math.round((e.loaded * 100) / e.total)
          if (uploadProgress < 100) progress.value = uploadProgress
        }
      })

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)) }
          catch { reject(new Error('Respon server tidak valid')) }
        } else {
          reject(new Error(xhr.responseText || 'Gagal mengunggah'))
        }
      }

      xhr.onerror = () => reject(new Error('Terjadi kesalahan jaringan'))
      xhr.timeout = 3600000
      xhr.open('POST', '/api/transcribe')
      xhr.send(formData)
    })

    if (result.success) {
      transcript.value = result.transcript
      segments.value = result.segments
      cinematicGroups.value = result.cinematicGroups || []
      speakerTrack.value = result.speakerTrack || []
      dominantSpeaker.value = result.dominantSpeaker || null
      vadSegments.value = result.vadSegments || []
      videoId.value = result.videoId
      musicId.value = result.musicId
      
      // Map gallery IDs back to our local files
      if (result.galleryIds && result.galleryIds.length === galleryFiles.value.length) {
        result.galleryIds.forEach((id, i) => {
          galleryFiles.value[i].serverId = id
        })
      }

      status.value = 'done'
      toast.success('Transkripsi selesai!')
      
      // Auto-extract highlights
      extractTopics()
    } else {
      throw new Error(result.message || 'Gagal mendapatkan transkrip')
    }
  } catch (err) {
    status.value = 'error'
    errorMessage.value = err.message || 'Terjadi kesalahan yang tidak terduga'
    toast.error(errorMessage.value)
  }
}

const extractTopics = async () => {
  if (!segments.value?.length) return

  topicStatus.value = 'loading'
  topics.value = []

  try {
    const res = await $fetch('/api/topics', {
      method: 'POST',
      body: { segments: segments.value },
    })

    if (res.success && res.topics?.length) {
      topics.value = res.topics
      topicStatus.value = 'done'
      toast.success(`${res.topics.length} highlight ditemukan!`)
    } else {
      throw new Error('Tidak ada highlight yang ditemukan')
    }
  } catch (err) {
    topicStatus.value = 'error'
    toast.error(err.message || 'Gagal mengekstrak highlight')
  }
}

const processVideo = async (action, start = null, end = null, title = null) => {
  if (!videoId.value) return

  const taskId = 'task_' + Math.random().toString(36).substring(2, 11)
  currentTaskId.value = taskId
  isProcessing.value = true
  
  try {
    const res = await $fetch('/api/process', {
      method: 'POST',
      body: {
        videoId: videoId.value,
        musicId: musicId.value,
        segments: segments.value,
        cinematicGroups: cinematicGroups.value,
        speakerTrack: speakerTrack.value,
        dominantSpeaker: dominantSpeaker.value,
        action,
        start,
        end,
        title,
        subtitleSize: subtitleSize.value,
        subtitleColor: subtitleColor.value,
        subtitleStyle: subtitleStyle.value,
        effect: selectedEffect.value,
        blankLast5: blankLast5.value,
        galleryIds: (() => {
          if (action !== 'cut' || !title) return [];
          const topic = topics.value.find(t => t.title === title);
          if (!topic || !topic.galleryIds || !topic.galleryIds.length) return [];
          return topic.galleryIds.map(gid => {
            const gf = galleryFiles.value.find(g => g.id === gid);
            return gf ? gf.serverId : null;
          }).filter(Boolean);
        })(),
        taskId
      }
    })

    progress.value = 100

    if (res.success) {
      processedVideoUrl.value = res.downloadUrl
      toast.success('Video berhasil diproses!')
      
      // Auto-trigger download
      const a = document.createElement('a')
      a.href = res.downloadUrl
      const safeTitle = title ? title.toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 50) : 'processed'
      a.download = `${safeTitle}.mp4`
      a.click()
    }
  } catch (err) {
    toast.error(err.message || 'Gagal memproses video')
  } finally {
    isProcessing.value = false
  }
}

const copyToClipboard = () => {
  navigator.clipboard.writeText(transcript.value)
  toast.success('Disalin ke clipboard')
}

const downloadTxt = () => {
  const blob = new Blob([transcript.value], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${file.value.name.split('.')[0]}_transcript.txt`
  a.click()
  URL.revokeObjectURL(url)
  toast.success('File diunduh')
}

const reset = () => {
  file.value = null
  musicFile.value = null
  status.value = 'idle'
  transcript.value = ''
  progress.value = 0
  errorMessage.value = ''
  topics.value = []
  topicStatus.value = 'idle'
  showTranscript.value = false
  segments.value = []
  cinematicGroups.value = []
  speakerTrack.value = []
  dominantSpeaker.value = null
  vadSegments.value = []
  videoId.value = ''
  musicId.value = ''
  processedVideoUrl.value = ''
}

const formatSize = (bytes) => {
  if (!bytes) return '0 Bytes'
  const k = 1024
  const sizes = ['Bytes', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

const formatTimestamp = (seconds) => {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

const statusText = computed(() => {
  if (status.value === 'uploading') {
    if (progress.value < 100 && statusLog.value === 'Memulai proses...') return 'Mengunggah Video...'
    return statusLog.value || 'Memproses...'
  }
  return ''
})
</script>


<template>
  <div class="min-h-screen bg-zinc-950 text-zinc-50 p-4 md:p-8 flex flex-col items-center pb-20">
    <Toaster position="top-center" richColors theme="dark" />

    <header class="max-w-2xl w-full text-center mb-12 space-y-3 pt-10">
      <div class="inline-flex items-center gap-2 text-zinc-500 text-xs font-mono tracking-widest uppercase mb-2">
        <span class="w-6 h-px bg-zinc-700"></span>
        Shorts AI Studio
        <span class="w-6 h-px bg-zinc-700"></span>
      </div>
      <h1 class="text-4xl md:text-5xl font-extrabold tracking-tight text-white">
        Video<span class="text-zinc-400">Shorts</span>
      </h1>
      <p class="text-zinc-500 text-base">
        Transkripsi otomatis, potong bagian menarik, dan tambahkan subtitle dalam sekejap.
      </p>
    </header>

    <main class="max-w-3xl w-full space-y-8">

      <!-- ========================= UPLOAD CARD ========================= -->
      <Card v-if="status === 'idle' || status === 'error'" class="border-zinc-800 bg-zinc-900 shadow-2xl">
        <CardHeader class="pb-4">
          <CardTitle class="text-zinc-100">Unggah Video</CardTitle>
          <CardDescription class="text-zinc-500">Mulai buat konten shorts Anda dari sini.</CardDescription>
        </CardHeader>
        <CardContent class="space-y-4">
          <div
            class="flex flex-col items-center justify-center border-2 border-dashed rounded-xl p-12 transition-all cursor-pointer"
            :class="dropActive || file ? 'border-white/20 bg-white/5' : 'border-zinc-800 hover:border-zinc-700 hover:bg-zinc-800/30'"
            @dragover.prevent="dropActive = true"
            @dragleave.prevent="dropActive = false"
            @drop.prevent="onDrop"
            @click="$refs.fileInput.click()"
          >
            <input type="file" ref="fileInput" hidden accept="video/*" @change="onFileChange">

            <div v-if="!file" class="flex flex-col items-center space-y-4 text-center">
              <div class="p-4 bg-zinc-800 rounded-2xl shadow-inner">
                <svg class="w-8 h-8 text-zinc-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
                </svg>
              </div>
              <div>
                <p class="text-base font-semibold text-zinc-200">Klik atau seret file video</p>
                <p class="text-xs text-zinc-600 mt-1">MP4, MKV, AVI, MOV up to 5GB</p>
              </div>
            </div>

            <div v-else class="flex items-center gap-4 w-full">
              <div class="p-3 bg-zinc-800 rounded-xl border border-white/5">
                <svg class="w-6 h-6 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" d="m15.75 10.5 4.72-4.72a.75.75 0 0 1 1.28.53v11.38a.75.75 0 0 1-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 0 0 2.25-2.25v-9a2.25 2.25 0 0 0-2.25-2.25h-9A2.25 2.25 0 0 0 2.25 7.5v9a2.25 2.25 0 0 0 2.25 2.25Z" />
                </svg>
              </div>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-semibold text-zinc-200 truncate">{{ file.name }}</p>
                <p class="text-xs text-zinc-500">{{ formatSize(file.size) }}</p>
              </div>
              <Button variant="ghost" size="sm" @click.stop="file = null" class="text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800">
                Ganti
              </Button>
            </div>
          </div>

          <!-- Music Upload -->
          <div 
            class="flex items-center gap-4 p-4 bg-zinc-800/30 border border-zinc-800 rounded-xl hover:bg-zinc-800/50 transition-all cursor-pointer group"
            @click="$refs.musicInput.click()"
          >
            <input type="file" ref="musicInput" hidden accept="audio/*" @change="onMusicChange">
            <div class="p-2 bg-zinc-800 rounded-lg group-hover:bg-zinc-700 transition-colors">
              <svg class="w-5 h-5 text-zinc-400 group-hover:text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"></path></svg>
            </div>
            <div class="flex-1 min-w-0">
               <p class="text-xs font-bold text-zinc-300">{{ musicFile ? musicFile.name : 'Tambahkan Musik Latar (Opsional)' }}</p>
               <p class="text-[10px] text-zinc-600">{{ musicFile ? formatSize(musicFile.size) : 'Format MP3, WAV, AAC' }}</p>
            </div>
            <Button v-if="musicFile" variant="ghost" size="sm" @click.stop="musicFile = null" class="h-8 w-8 p-0 text-zinc-600 hover:text-red-400">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
            </Button>
          </div>

          <!-- Gallery Section -->
          <div class="space-y-3">
            <div class="flex items-center justify-between">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider">Gallery Videos (B-Roll)</label>
              <Button variant="outline" size="sm" @click="$refs.galleryInput.click()" class="h-7 text-[10px] bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-white">
                + Tambah Video
              </Button>
            </div>
            <input type="file" ref="galleryInput" hidden multiple accept="video/*" @change="onGalleryChange">
            
            <div v-if="galleryFiles.length > 0" class="grid grid-cols-2 md:grid-cols-4 gap-2">
              <div v-for="gf in galleryFiles" :key="gf.id" class="group relative aspect-video bg-zinc-800 rounded-lg overflow-hidden border border-zinc-700 hover:border-amber-500/50 transition-colors">
                <video :src="gf.url" class="w-full h-full object-cover opacity-60"></video>
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <button @click="removeGalleryFile(gf.id)" class="p-1.5 bg-red-500/20 text-red-400 rounded-full hover:bg-red-500 hover:text-white transition-all">
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                  </button>
                </div>
                <div class="absolute bottom-0 inset-x-0 bg-black/60 p-1 text-[8px] text-zinc-400 truncate">{{ gf.name }}</div>
              </div>
            </div>
          </div>

          <Alert v-if="status === 'error'" variant="destructive" class="bg-red-950/20 border-red-900/50 text-red-400">
            <AlertDescription>{{ errorMessage }}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter class="border-t border-zinc-800/50 pt-6">
          <Button
            size="lg"
            :disabled="!file"
            @click="uploadVideo"
            class="w-full font-bold bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800/50 disabled:text-zinc-700 transition-all active:scale-[0.98]"
          >
            Mulai Transkripsi AI
          </Button>
        </CardFooter>
      </Card>

      <!-- ========================= PROCESSING ========================= -->
      <Card v-if="status === 'uploading'" class="border-zinc-800 bg-zinc-900 overflow-hidden">
        <div class="h-1 bg-zinc-800">
          <div class="h-full bg-white transition-all duration-300" :style="{ width: `${progress}%` }"></div>
        </div>
        <CardContent class="py-20 flex flex-col items-center space-y-6">
          <div class="flex items-center gap-3">
             <div class="w-2 h-2 bg-white rounded-full animate-bounce"></div>
             <div class="w-2 h-2 bg-white rounded-full animate-bounce [animation-delay:0.2s]"></div>
             <div class="w-2 h-2 bg-white rounded-full animate-bounce [animation-delay:0.4s]"></div>
          </div>
          <div class="text-center space-y-2">
            <h3 class="text-xl font-bold text-white tracking-tight">{{ statusText }}</h3>
            <p class="text-zinc-500 max-w-xs mx-auto text-sm leading-relaxed">
              AI sedang menganalisis audio video Anda. <br>Harap tunggu sebentar.
            </p>
          </div>
        </CardContent>
      </Card>

      <!-- ========================= RESULTS ========================= -->
      <template v-if="status === 'done'">

        <!-- Result Header -->
        <div class="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-zinc-900/50 p-4 rounded-2xl border border-zinc-800">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 bg-emerald-500/10 rounded-full flex items-center justify-center text-emerald-500">
              <svg class="w-6 h-6" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              </svg>
            </div>
            <div>
              <p class="font-bold text-white">Transkripsi Siap</p>
              <p class="text-xs text-zinc-500">{{ file?.name }}</p>
            </div>
          </div>
          <div class="flex items-center gap-2 w-full md:w-auto">
            <Button variant="outline" size="sm" @click="openGlobalEditModal" class="flex-1 md:flex-none border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-400">
              <svg class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
              Edit Transkrip
            </Button>
            <Button variant="outline" size="sm" @click="reset" class="flex-1 md:flex-none border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-400">
              Reset
            </Button>
            <Button 
              size="sm" 
              @click="processVideo('subtitle')" 
              :disabled="isProcessing"
              class="flex-1 md:flex-none bg-blue-600 text-white hover:bg-blue-500 font-bold px-4"
            >
              <span v-if="isProcessing" class="mr-2 h-4 w-4 animate-spin border-2 border-white/20 border-t-white rounded-full"></span>
              Hardcode Subtitle
            </Button>
          </div>
        </div>

        <!-- Processing Progress Overlay -->
        <div v-if="isProcessing" class="bg-zinc-900 border border-blue-500/30 rounded-2xl p-6 mb-8 space-y-4">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-3">
              <div class="w-2 h-2 bg-blue-500 rounded-full animate-pulse"></div>
              <h3 class="text-sm font-bold text-white">Sedang Memproses Video...</h3>
            </div>
            <span class="text-xs font-mono text-blue-400">{{ progress }}%</span>
          </div>
          <div class="h-2 bg-zinc-800 rounded-full overflow-hidden">
            <div class="h-full bg-blue-500 transition-all duration-300" :style="{ width: `${progress}%` }"></div>
          </div>
          <p class="text-[10px] text-zinc-500 italic">Harap jangan menutup halaman ini selama proses rendering.</p>
        </div>

        <div v-if="processedVideoUrl" class="p-4 bg-blue-500/10 border border-blue-500/20 rounded-xl flex items-center justify-between">
           <p class="text-sm text-blue-300 font-medium">Video Anda sudah siap diunduh!</p>
           <Button variant="link" as="a" :href="processedVideoUrl" download class="text-blue-400 font-bold">Unduh Sekarang</Button>
        </div>

        <!-- Video Settings -->
        <div class="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 mb-8 space-y-6">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-bold text-zinc-100 flex items-center gap-2">
              <svg class="w-4 h-4 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"></path></svg>
              Global Video Settings
            </h3>
          </div>
          
          <div class="space-y-8">
            <!-- Subtitle Style Radio Cards -->
            <div class="space-y-4">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider flex items-center gap-1">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z"></path></svg>
                Subtitle Animation Style
              </label>
              <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div v-for="s in stylesList" :key="s.id" 
                  @click="subtitleStyle = s.id"
                  :class="[
                    'relative p-4 rounded-xl border-2 cursor-pointer transition-all duration-300 group',
                    subtitleStyle === s.id ? 'border-amber-500 bg-amber-500/10 shadow-[0_0_20px_rgba(245,158,11,0.2)]' : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-600'
                  ]"
                >
                  <div class="flex flex-col gap-1">
                    <span :class="['text-sm font-bold', subtitleStyle === s.id ? 'text-amber-500' : 'text-zinc-300 group-hover:text-white']">{{ s.name }}</span>
                    <span class="text-[10px] text-zinc-500 line-clamp-1">{{ s.desc }}</span>
                  </div>
                  <div v-if="subtitleStyle === s.id" class="absolute top-2 right-2">
                    <div class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Video Effects Radio Cards -->
            <div class="space-y-4">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider flex items-center gap-1">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"></path></svg>
                Cinematic Visual Effects
              </label>
              <div class="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div v-for="e in effectsList" :key="e.id" 
                  @click="selectedEffect = e.id"
                  :class="[
                    'relative p-4 rounded-xl border-2 cursor-pointer transition-all duration-300 flex flex-col items-center gap-3 text-center group',
                    selectedEffect === e.id ? 'border-amber-500 bg-amber-500/10 shadow-[0_0_20px_rgba(245,158,11,0.2)]' : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-600'
                  ]"
                >
                  <div :class="['p-2 rounded-lg transition-colors', selectedEffect === e.id ? 'bg-amber-500 text-black' : 'bg-zinc-800 text-zinc-400 group-hover:text-white']">
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" :d="e.icon"></path>
                    </svg>
                  </div>
                  <span :class="['text-[11px] font-bold uppercase tracking-tight', selectedEffect === e.id ? 'text-amber-500' : 'text-zinc-500 group-hover:text-zinc-300']">{{ e.name }}</span>
                </div>
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6 border-t border-zinc-800">
            <!-- Subtitle Size -->
            <div class="space-y-2">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider flex justify-between">
                <span>Subtitle Size</span>
                <span class="text-amber-500">{{ subtitleSize }}px</span>
              </label>
              <input type="range" v-model="subtitleSize" min="40" max="150" class="w-full h-1 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-amber-500">
            </div>
            
            <!-- Subtitle Color -->
            <div class="space-y-2">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider">Subtitle Color</label>
              <div class="flex items-center gap-3 bg-zinc-800/50 p-1.5 rounded-lg border border-zinc-800 h-[42px]">
                <input type="color" v-model="subtitleColor" class="w-8 h-8 bg-transparent border-none rounded cursor-pointer">
                <span class="text-xs text-zinc-400 font-mono">{{ subtitleColor }}</span>
              </div>
            </div>

            <!-- Blank Last 5s -->
            <div class="space-y-2">
              <label class="text-[10px] text-zinc-500 uppercase font-bold tracking-wider">Outro Option</label>
              <div class="flex items-center gap-2 h-[42px]">
                <button 
                  @click="blankLast5 = !blankLast5"
                  class="flex-1 flex items-center justify-between px-3 h-full rounded-lg border transition-all"
                  :class="blankLast5 ? 'bg-amber-500/10 border-amber-500/50 text-amber-500' : 'bg-zinc-800 border-zinc-700 text-zinc-500'"
                >
                  <span class="text-xs font-bold">Blank 5s Akhir</span>
                  <div class="w-4 h-4 rounded-full border-2 flex items-center justify-center" :class="blankLast5 ? 'border-amber-500' : 'border-zinc-700'">
                    <div v-if="blankLast5" class="w-2 h-2 bg-amber-500 rounded-full"></div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Tabs or Content Areas -->
        <div class="grid grid-cols-1 gap-8">
          
          <!-- Smart Features (Main Area) -->
          <div class="space-y-6">
            
            <!-- Topics -->
            <div class="space-y-4">
              <h3 class="text-sm font-bold text-zinc-400 uppercase tracking-widest flex items-center gap-2">
                <svg class="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                Smart Topics
              </h3>
              
              <div v-if="topicStatus === 'loading'" class="flex flex-col items-center py-8 space-y-3 bg-zinc-900 rounded-xl border border-zinc-800">
                <div class="w-8 h-8 border-2 border-amber-500/20 border-t-amber-500 rounded-full animate-spin"></div>
                <p class="text-[10px] text-zinc-500 uppercase tracking-widest font-bold">AI sedang mencari highlight terbaik...</p>
              </div>

              <div v-if="topicStatus === 'done'" class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div 
                  v-for="(topic, idx) in topics" 
                  :key="idx"
                  class="p-4 bg-zinc-900 border border-zinc-800 rounded-xl space-y-4 hover:border-amber-500/50 transition-colors flex flex-col justify-between"
                >
                  <div class="space-y-3">
                    <div class="flex justify-between items-start mb-2">
                      <div class="flex-1 mr-4">
                        <input 
                          v-model="topic.title"
                          class="w-full bg-transparent text-xs font-bold text-white outline-none focus:ring-1 focus:ring-amber-500/20 rounded p-1"
                        />
                      </div>
                      <span class="text-[10px] font-mono text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded shrink-0">{{ topic.duration }}s</span>
                    </div>
                    <textarea 
                      v-model="topic.summary"
                      class="w-full bg-transparent text-[11px] text-zinc-500 leading-relaxed outline-none focus:ring-1 focus:ring-amber-500/20 rounded p-1 resize-none"
                      rows="2"
                    ></textarea>

                    <!-- Gallery Inserter for Topic -->
                    <div v-if="galleryFiles.length > 0" class="pt-3 border-t border-zinc-800/50 mt-2">
                      <label class="text-[10px] text-zinc-500 uppercase font-bold mb-2 block tracking-wider">Selipkan B-Roll</label>
                      
                      <div class="grid grid-cols-2 gap-2">
                        <div 
                          v-for="gf in galleryFiles" 
                          :key="gf.id"
                          @click="() => {
                            if (!topic.galleryIds) topic.galleryIds = [];
                            if (topic.galleryIds.includes(gf.id)) {
                              topic.galleryIds = topic.galleryIds.filter(id => id !== gf.id);
                            } else {
                              topic.galleryIds.push(gf.id);
                            }
                          }"
                          :class="[
                            'relative group cursor-pointer rounded-lg border p-2 transition-all duration-300',
                            (topic.galleryIds || []).includes(gf.id) 
                              ? 'bg-amber-500/10 border-amber-500/50 ring-1 ring-amber-500/20' 
                              : 'bg-zinc-900/50 border-zinc-800 hover:border-zinc-700 hover:bg-zinc-800/80'
                          ]"
                        >
                          <div class="flex items-center gap-2">
                            <div :class="[
                              'w-8 h-8 rounded flex items-center justify-center transition-colors',
                              (topic.galleryIds || []).includes(gf.id) ? 'bg-amber-500 text-black' : 'bg-zinc-800 text-zinc-500'
                            ]">
                              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                              </svg>
                            </div>
                            <div class="flex-1 min-w-0">
                              <p class="text-[10px] font-medium truncate" :class="(topic.galleryIds || []).includes(gf.id) ? 'text-amber-500' : 'text-zinc-300'">
                                {{ gf.name }}
                              </p>
                              <p class="text-[8px] text-zinc-600 uppercase tracking-tighter">B-Roll</p>
                            </div>
                            <div v-if="(topic.galleryIds || []).includes(gf.id)" class="absolute -top-1 -right-1 bg-amber-500 text-black rounded-full p-0.5 shadow-lg">
                              <svg xmlns="http://www.w3.org/2000/svg" class="h-2 w-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
                              </svg>
                            </div>
                          </div>
                        </div>
                      </div>

                      <p v-if="!(topic.galleryIds || []).length" class="text-[9px] text-zinc-600 mt-2 italic">
                        Belum ada B-roll yang dipilih. Klik video di atas untuk menyisipkan.
                      </p>
                    </div>
                  </div>
                  <div class="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/50">
                    <div class="flex flex-wrap gap-1">
                      <Badge v-for="tag in topic.tags" :key="tag" class="text-[8px] bg-zinc-800 text-zinc-500 border-none px-1.5 py-0">{{ tag }}</Badge>
                    </div>
                    <div class="flex items-center gap-2">
                      <Button 
                        size="sm" 
                        variant="outline" 
                        @click="openTopicEditModal(topic)"
                        class="h-8 text-[10px] border-zinc-700 hover:bg-zinc-800 text-zinc-300 font-bold px-3"
                      >
                        <svg class="w-3 h-3 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
                        Edit Subtitle
                      </Button>
                      <Button 
                        size="sm" 
                        variant="secondary" 
                        @click="processVideo('cut', topic.start, topic.end, topic.title)"
                        class="h-8 text-[10px] bg-amber-500 text-black hover:bg-amber-400 font-bold px-4"
                      >
                        Potong Klip
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            
            <!-- Export Actions -->
            <div class="space-y-3">
              <h3 class="text-sm font-bold text-zinc-400 uppercase tracking-widest">Aksi Tambahan</h3>
              <div class="grid grid-cols-2 gap-2">
                <Button variant="outline" size="sm" @click="copyToClipboard" class="border-zinc-800 bg-zinc-900 text-xs py-5">Salin Teks</Button>
                <Button variant="outline" size="sm" @click="downloadTxt" class="border-zinc-800 bg-zinc-900 text-xs py-5">Unduh .TXT</Button>
              </div>
            </div>
          </div>
        </div>
      </template>
    </main>

    <!-- Subtitle Edit Modal -->
    <Transition name="fade">
      <div v-if="showEditModal" class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-sm">
        <div class="bg-zinc-950 border border-zinc-800 w-full max-w-4xl max-h-[90vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden">
          <div class="p-6 border-b border-zinc-800 flex items-center justify-between">
            <div>
              <h2 class="text-xl font-bold text-white">{{ editingTopic ? 'Edit Subtitle Klip' : 'Edit Transkrip Lengkap' }}</h2>
              <p class="text-xs text-zinc-500">{{ editingTopic ? 'Perbaiki teks subtitle khusus untuk bagian klip ini.' : 'Perbaiki teks subtitle sebelum video diproduksi.' }}</p>
            </div>
            <Button variant="ghost" size="sm" @click="showEditModal = false" class="text-zinc-500 hover:text-white">
              <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
            </Button>
          </div>
          
          <div class="flex-1 overflow-y-auto p-6 space-y-4 custom-scrollbar">
            <div v-for="(seg, i) in segmentsToEdit" :key="i" class="flex gap-4 p-4 bg-zinc-900/50 rounded-2xl border border-zinc-800/50 group hover:border-zinc-700 transition-colors">
              <div class="w-20 shrink-0 text-[10px] font-mono text-zinc-600 pt-2">{{ formatTimestamp(seg.timestamp[0]) }}</div>
              <textarea 
                v-model="seg.text"
                class="flex-1 bg-transparent text-sm text-zinc-300 outline-none focus:ring-1 focus:ring-amber-500/20 rounded p-2 resize-none"
                rows="2"
              ></textarea>
            </div>
          </div>

          <div class="p-6 border-t border-zinc-800 bg-zinc-900/50 flex justify-end">
            <Button @click="showEditModal = false" class="bg-white text-black hover:bg-zinc-200 font-bold px-8">Simpan Perubahan</Button>
          </div>
        </div>
      </div>
    </Transition>

    <footer class="mt-auto py-10 text-zinc-700 text-[10px] font-mono tracking-widest uppercase text-center">
      Powered by Local Whisper Engine & FFmpeg • 2024
    </footer>
  </div>
</template>

<style>
body {
  background-color: #09090b;
}
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: #27272a;
  border-radius: 10px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: #3f3f46;
}
.fade-enter-active, .fade-leave-active {
  transition: opacity 0.3s ease;
}
.fade-enter-from, .fade-leave-to {
  opacity: 0;
}
</style>

