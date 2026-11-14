import { Link, Route, Routes } from 'react-router-dom';

function HomePage() {
  return (
    <div className="page-shell">
      <aside className="sidebar">
        <div className="brand">Taima</div>
        <nav>
          <Link to="/login">Login</Link>
          <Link to="/register">Register</Link>
          <Link to="/vendor">Vendor</Link>
          <Link to="/requester">Requester</Link>
        </nav>
      </aside>
      <main className="content">
        <h1>Master data supplier onboarding</h1>
        <p>Secure onboarding flow for vendors and requesters across the Western, Nordic, and TGBST project scopes.</p>
      </main>
    </div>
  );
}

function LoginPage() {
  return (
    <div className="card form-card">
      <h2>Login</h2>
      <form>
        <label>Email</label>
        <input type="email" defaultValue="requester@example.com" />
        <label>Password</label>
        <input type="password" defaultValue="StrongPass!123" />
        <button type="button">Sign in</button>
      </form>
    </div>
  );
}

function RegisterPage() {
  return (
    <div className="card form-card">
      <h2>Requester registration</h2>
      <form>
        <label>Full name</label>
        <input type="text" defaultValue="Réseau Test" />
        <label>Email</label>
        <input type="email" defaultValue="requester@example.com" />
        <label>Password</label>
        <input type="password" defaultValue="StrongPass!123" />
        <button type="button">Create account</button>
      </form>
    </div>
  );
}

function VendorPage() {
  return (
    <div className="card form-card">
      <h2>Vendor onboarding dashboard</h2>
      <div className="status-row">
        <span className="badge badge-info">Pending</span>
        <span className="badge badge-warning">Missing information</span>
      </div>
      <ul>
        <li>Profile completion</li>
        <li>Document upload</li>
        <li>Status tracking</li>
      </ul>
    </div>
  );
}

function RequesterPage() {
  return (
    <div className="card form-card">
      <h2>Requester workspace</h2>
      <div className="stats-grid">
        <div className="stat-box"><strong>12</strong><span>Pending</span></div>
        <div className="stat-box"><strong>4</strong><span>Approved</span></div>
        <div className="stat-box"><strong>2</strong><span>Rejected</span></div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/vendor" element={<VendorPage />} />
      <Route path="/requester" element={<RequesterPage />} />
    </Routes>
  );
}
