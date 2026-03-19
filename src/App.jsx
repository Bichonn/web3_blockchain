import { useState, useEffect } from 'react'
import { BrowserProvider, Contract } from 'ethers'
import ABI from './abi.json'
import { CONTRACT_ADDRESS, EXPECTED_CHAIN_ID, EXPECTED_NETWORK_NAME } from './config'

const CANDIDATE_NAMES = ['Léon Blum', 'Jacques Chirac', 'François Mitterrand']

function App() {
  // === TOUS LES ÉTATS ===
  const [account, setAccount] = useState(null)
  const [provider, setProvider] = useState(null)
  const [candidates, setCandidates] = useState([])
  const [error, setError] = useState(null)
  const [isVoting, setIsVoting] = useState(false)
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [txHash, setTxHash] = useState(null)
  const [lastBlockNumber, setLastBlockNumber] = useState(null)
  const [lastEvent, setLastEvent] = useState(null)
  const [explorerEvents, setExplorerEvents] = useState([])
  const [explorerOpen, setExplorerOpen] = useState(false)
  const [explorerLoading, setExplorerLoading] = useState(false)

  // === ÉTAPE 1 : Charger les candidats au démarrage (sans wallet) ===
  useEffect(() => {
    const init = async () => {
      if (!window.ethereum) return
      try {
        const p = new BrowserProvider(window.ethereum)
        setProvider(p)
        await loadCandidates(p)
      } catch { /* silencieux si MetaMask n'est pas disponible */ }
    }
    init()
  }, [])

  // Fonction qui lit les 3 candidats depuis la blockchain
  const loadCandidates = async (_provider) => {
    const contrat = new Contract(CONTRACT_ADDRESS, ABI, _provider)
    const count = await contrat.getCandidatesCount()
    const list = []
    for (let i = 0; i < Number(count); i++) {
      const [name, voteCount] = await contrat.getCandidate(i)
      list.push({ id: i, name, votes: Number(voteCount) })
    }
    setCandidates(list)
  }

  // === ÉTAPE 2 : Connexion MetaMask ===
  const connectWallet = async () => {
    try {
      if (!window.ethereum) {
        setError("MetaMask n'est pas installé.")
        return
      }

      const _provider = new BrowserProvider(window.ethereum)
      await _provider.send("eth_requestAccounts", [])

      const network = await _provider.getNetwork()
      if (network.chainId !== BigInt(EXPECTED_CHAIN_ID)) {
        setError(`Mauvais réseau — connectez MetaMask sur ${EXPECTED_NETWORK_NAME}.`)
        return
      }

      const signer = await _provider.getSigner()
      const address = await signer.getAddress()

      setAccount(address)
      setProvider(_provider)
      setError(null)
      await loadCandidates(_provider)
    } catch {
      setError("Connexion refusée.")
    }
  }

  // === ÉTAPE 3 : Voter pour un candidat ===
  const vote = async (candidateIndex) => {
    try {
      setIsVoting(true)
      setError(null)

      const signer = await provider.getSigner()
      const voteContract = new Contract(CONTRACT_ADDRESS, ABI, signer)

      // Vérifier le cooldown AVANT d'envoyer la transaction
      const secondsLeft = Number(await voteContract.getTimeUntilNextVote(account))
      if (secondsLeft > 0) {
        setCooldownSeconds(secondsLeft)
        setIsVoting(false)
        return
      }

      // Envoi de la transaction → MetaMask ouvre une popup
      const tx = await voteContract.vote(candidateIndex)
      setTxHash(tx.hash)

      // Attendre la confirmation on-chain (~12 secondes)
      const receipt = await tx.wait()
      setLastBlockNumber(receipt.blockNumber)

      // Recharger les résultats et démarrer le cooldown
      await loadCandidates(provider)
      setCooldownSeconds(3 * 60) // 3 minutes
    } catch (err) {
      setError(err.code === 4001 ? "Transaction annulée." : "Erreur : " + err.message)
    } finally {
      setIsVoting(false)
    }
  }

  // === ÉTAPE 4 : Compte à rebours du cooldown ===
  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = setInterval(() => {
      setCooldownSeconds(prev => {
        if (prev <= 1) { clearInterval(timer); return 0 }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [cooldownSeconds])

  // === ÉTAPE 5 : Écouter les votes en temps réel ===
  useEffect(() => {
    if (!provider) return

    let listenContract
    try {
      listenContract = new Contract(CONTRACT_ADDRESS, ABI, provider)

      const handler = (voter, candidateIndex) => {
        const idx = Number(candidateIndex)
        setLastEvent({
          voter: voter.slice(0, 6) + '...' + voter.slice(-4),
          candidateName: CANDIDATE_NAMES[idx]
        })
        loadCandidates(provider)
      }

      listenContract.on("Voted", handler)

      return () => { listenContract.off("Voted", handler) }
    } catch (err) {
      console.warn("Impossible d'écouter les events :", err.message)
    }
  }, [provider])

  // === ÉTAPE 6 : Explorer l'historique on-chain ===
  const loadExplorerEvents = async () => {
    if (!provider) return
    setExplorerLoading(true)
    try {
      const ec = new Contract(CONTRACT_ADDRESS, ABI, provider)
      const raw = await ec.queryFilter(ec.filters.Voted(), -1000)
      const last20 = raw.slice(-20).reverse()

      const enriched = await Promise.all(last20.map(async (e) => {
        const idx = Number(e.args.candidateIndex)
        let timestamp = null, gasUsed = null
        try {
          const block = await provider.getBlock(e.blockNumber)
          timestamp = block?.timestamp ?? null
        } catch { /* silencieux */ }
        try {
          const receipt = await provider.getTransactionReceipt(e.transactionHash)
          gasUsed = receipt?.gasUsed != null ? Number(receipt.gasUsed) : null
        } catch { /* silencieux */ }

        return {
          hash: e.transactionHash,
          blockNumber: e.blockNumber,
          voter: e.args.voter,
          candidateName: CANDIDATE_NAMES[idx] ?? `Candidat #${idx}`,
          timestamp,
          gasUsed,
        }
      }))

      setExplorerEvents(enriched)
    } catch {
      setExplorerEvents([])
    } finally {
      setExplorerLoading(false)
    }
  }

  useEffect(() => {
    if (explorerOpen && provider) loadExplorerEvents()
  }, [explorerOpen])

  // === AFFICHAGE ===
  return (
    <div style={{ maxWidth: '800px', margin: '0 auto', padding: '20px', fontFamily: 'sans-serif' }}>
      <h1>🗳 Élection Présidentielle On-Chain</h1>

      {/* ÉTAPE 2 — Bouton connexion / adresse */}
      {!account ? (
        <button onClick={connectWallet} style={{ padding: '10px 20px', fontSize: '16px', cursor: 'pointer' }}>
          🦊 Connecter MetaMask
        </button>
      ) : (
        <p>✅ Connecté : <strong>{account}</strong> · {EXPECTED_NETWORK_NAME}</p>
      )}

      {/* Erreurs */}
      {error && <p style={{ color: 'red' }}>⚠ {error}</p>}

      {/* ÉTAPE 5 — Dernier vote en temps réel */}
      {lastEvent && (
        <div style={{ background: '#f0fff0', padding: '10px', borderRadius: '8px', margin: '10px 0' }}>
          ⚡ Nouveau vote —{' '}
          <strong>{lastEvent.voter}</strong> a voté pour{' '}
          <strong>{lastEvent.candidateName}</strong>
        </div>
      )}

      {/* ÉTAPE 1 + 3 — Liste des candidats + boutons de vote */}
      <h2>Résultats</h2>
      {candidates.map(c => (
        <div key={c.id} style={{ padding: '10px', margin: '5px 0', background: '#f5f5f5', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>
            <strong>{c.name}</strong> — {c.votes} vote(s)
          </span>
          {account && cooldownSeconds === 0 && (
            <button
              onClick={() => vote(c.id)}
              disabled={isVoting}
              style={{ padding: '8px 16px', cursor: isVoting ? 'wait' : 'pointer' }}
            >
              {isVoting ? '⏳ En cours...' : '🗳 Voter'}
            </button>
          )}
        </div>
      ))}

      {/* ÉTAPE 3 — Infos transaction */}
      {txHash && <p>📨 Transaction envoyée : <code>{txHash}</code></p>}
      {lastBlockNumber && <p>✅ Incluse dans le bloc #{lastBlockNumber}</p>}

      {/* ÉTAPE 4 — Compte à rebours */}
      {cooldownSeconds > 0 && (
        <div style={{ textAlign: 'center', margin: '20px 0' }}>
          <p>⏳ Prochain vote disponible dans :</p>
          <p style={{ fontSize: '32px', fontFamily: 'monospace', fontWeight: 'bold' }}>
            {String(Math.floor(cooldownSeconds / 60)).padStart(2, '0')}
            :
            {String(cooldownSeconds % 60).padStart(2, '0')}
          </p>
          <p style={{ fontSize: '12px', color: 'gray' }}>
            La blockchain enregistre l'heure de votre dernier vote via block.timestamp
          </p>
        </div>
      )}

      {/* ÉTAPE 6 — Blockchain Explorer */}
      <div style={{ marginTop: '30px' }}>
        <button onClick={() => setExplorerOpen(o => !o)} style={{ padding: '10px 20px', cursor: 'pointer' }}>
          {explorerOpen ? '🔽 Masquer l\'explorer' : '⛓ Blockchain Explorer'}
        </button>

        {explorerOpen && (
          <div style={{ marginTop: '10px' }}>
            {explorerLoading ? (
              <p>⏳ Chargement des données on-chain...</p>
            ) : explorerEvents.length === 0 ? (
              <p>Aucun vote enregistré pour l'instant.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                <thead>
                  <tr style={{ background: '#eee' }}>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Tx Hash</th>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Bloc</th>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Votant</th>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Candidat</th>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Heure</th>
                    <th style={{ padding: '8px', textAlign: 'left' }}>Gas</th>
                  </tr>
                </thead>
                <tbody>
                  {explorerEvents.map((e, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #ddd' }}>
                      <td style={{ padding: '8px' }}>
                        <a href={`https://sepolia.etherscan.io/tx/${e.hash}`}
                           target="_blank" rel="noopener noreferrer">
                          {e.hash.slice(0, 10)}...{e.hash.slice(-6)}
                        </a>
                      </td>
                      <td style={{ padding: '8px' }}>{e.blockNumber}</td>
                      <td style={{ padding: '8px' }}>{e.voter.slice(0, 10)}...{e.voter.slice(-6)}</td>
                      <td style={{ padding: '8px' }}>{e.candidateName}</td>
                      <td style={{ padding: '8px' }}>{e.timestamp ? new Date(e.timestamp * 1000).toLocaleString('fr-FR') : '—'}</td>
                      <td style={{ padding: '8px' }}>{e.gasUsed ? `${e.gasUsed.toLocaleString()} unités` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default App