import React, { useEffect, useState } from 'react';
import { useHistory } from '../hooks/useHistory';
import { useAppSelector } from '../redux-tool-kit/hooks/useAppSelector';
import { useAppDispatch } from '../redux-tool-kit/hooks/useAppDispatch';
import { setFilter } from '../redux-tool-kit/intervencion/intervencion.slice';
import { selectModelosDroneArray } from '../redux-tool-kit/modeloDrone/modeloDrone.selectors';
import { selectIntervencionesConPrecios } from '../redux-tool-kit/intervencion/intervencion.selectors';
import { ComboBox } from './common';
import { clearStoredListFilter, getStoredListFilter, saveStoredListFilter } from '../utils/listFilters';

interface IntervencionFilterState {
  text: string;
  modelo: string;
}

const INTERVENCIONES_FILTER_STORAGE_KEY = 'lista-intervenciones-filtros';
const DEFAULT_INTERVENCIONES_FILTERS: IntervencionFilterState = {
  text: '',
  modelo: '',
};

export default function ListaIntervenciones(): JSX.Element {
  const dispatch = useAppDispatch();
  const history = useHistory();
  const intervenciones = useAppSelector(selectIntervencionesConPrecios);
  const filter = useAppSelector((state) => state.intervencion.filter);
  const modelosDrone = useAppSelector(selectModelosDroneArray);

  const [selectedModelo, setSelectedModelo] = useState<string>(() =>
    getStoredListFilter<IntervencionFilterState>(INTERVENCIONES_FILTER_STORAGE_KEY, DEFAULT_INTERVENCIONES_FILTERS).modelo
  );

  useEffect(() => {
    const storedFilters = getStoredListFilter<IntervencionFilterState>(
      INTERVENCIONES_FILTER_STORAGE_KEY,
      DEFAULT_INTERVENCIONES_FILTERS
    );

    if (!filter && storedFilters.text) {
      dispatch(setFilter(storedFilters.text));
    }
  }, [dispatch, filter]);

  useEffect(() => {
    saveStoredListFilter(INTERVENCIONES_FILTER_STORAGE_KEY, {
      text: filter,
      modelo: selectedModelo,
    });
  }, [filter, selectedModelo]);

  const intervencionesList = intervenciones.filter(intervencion => {
    const searchFilter = !filter ||
           intervencion.data?.NombreInt?.toLowerCase().includes(filter.toLowerCase()) ||
           intervencion.data?.DescripcionInt?.toLowerCase().includes(filter.toLowerCase());

    const modeloFilter = !selectedModelo ||
           (selectedModelo === 'general' && !intervencion.data.ModeloDroneId) ||
           intervencion.data.ModeloDroneId === selectedModelo;

    return searchFilter && modeloFilter;
  });

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    dispatch(setFilter(e.target.value));
  }

  const resetFilters = () => {
    dispatch(setFilter(''));
    setSelectedModelo('');
    clearStoredListFilter(INTERVENCIONES_FILTER_STORAGE_KEY);
  };

  const formatPrice = (precio: number): string => {
    return precio.toLocaleString('es-AR', { style: 'currency', currency: 'ARS' });
  };

  const getModeloDroneName = (modeloId?: string): string => {
    if (!modeloId) return "General";
    const modelo = modelosDrone.find(m => m.id === modeloId);
    return modelo ? modelo.data.NombreModelo : modeloId;
  };

  const getPriceBadgeClass = (precio: number): string => {
    return precio < 0 ? 'bg-success' : 'bg-bluemcdron';
  };

  return (
    <div className="d-flex flex-column list-page-container">
      {/* Header fijo */}
      <div className="list-page-header p-4 pb-2 border-bottom" style={{ position: 'sticky', top: 0, zIndex: 100 }}>
        <h3 className="mb-0">Intervenciones</h3>
      </div>

      {/* Contenido con scroll */}
      <div className="flex-grow-1 overflow-auto">
        <div className="p-4 pt-3">
          <div className='card mb-3'>
        <div className='card-body list-filter-grid'>
          <div className='form-group'>
            <input
              type='text'
              className='form-control'
              placeholder='Buscar intervenciones...'
              value={filter}
              onChange={handleSearchChange}
            />
          </div>
          <div className='form-group mt-2'>
            <ComboBox
              options={[
                { value: 'general', label: 'General' },
                ...modelosDrone.map(modelo => ({ value: modelo.id, label: modelo.data.NombreModelo })),
              ]}
              value={selectedModelo}
              onChange={(option) => setSelectedModelo(option?.value ?? '')}
              placeholder="Todos los modelos"
              noOptionsMessage="No se encontraron modelos"
              isClearable
            />
          </div>
        </div>
        <div className='d-flex justify-content-end mt-2'>
          <button
            type='button'
            className='btn btn-link btn-sm p-0 text-muted'
            onClick={resetFilters}
          >
            Restaurar filtros
          </button>
        </div>
      </div>

      <div className="d-flex justify-content-between align-items-center mb-3">
        <div className="text-muted">
          <span>{intervencionesList.length} {intervencionesList.length === 1 ? 'intervención' : 'intervenciones'}</span>
        </div>

        <button
          className="btn w-auto bg-bluemcdron text-white"
          onClick={() => history.push('/inicio/intervenciones/new')}
        >
          <i className="bi bi-plus-circle me-1"></i> Nueva Intervención
        </button>
      </div>

      {intervencionesList.length === 0 ? (
        <div className="alert alert-info text-center" role="alert">
          No hay intervenciones que coincidan con los filtros.
        </div>
      ) : (
        <div className="entity-card-grid">
        {intervencionesList.map(intervencion => (
          <div
            key={intervencion.id}
            className='card mb-3 intervencion-list-card'
            aria-current='true'
            onClick={() => history.push(`/inicio/intervenciones/${intervencion.id}`)}
            style={{ cursor: 'pointer' }}
          >
            <div className='card-body p-3'>
              <div className='d-flex w-100 justify-content-between align-items-start gap-2'>
                <h5 className='mb-1 text-break' style={{ minWidth: 0 }}>{intervencion.data.NombreInt}</h5>
                <div className='d-flex flex-wrap justify-content-end gap-1 flex-shrink-0'>
                  {intervencion.data.Obsoleta && (
                    <span className="badge bg-warning text-dark">Obsoleta</span>
                  )}
                  <span className={`badge ${getPriceBadgeClass(intervencion.precioCalculado)}`}>
                    {formatPrice(intervencion.precioCalculado)}
                  </span>
                </div>
              </div>
              <div>
                <small className='text-muted'>
                  Modelo: {getModeloDroneName(intervencion.data.ModeloDroneId)}
                  {!intervencion.data.ModeloDroneId &&
                    <span className="ms-1 badge bg-secondary">General</span>
                  }
                </small>
              </div>
              <div>
                <small className='text-muted'>Tiempo est.: {intervencion.data.DuracionEstimada} min</small>
              </div>
              <div>
                <small className='text-muted intervencion-list-card-description'>
                  {intervencion.data.DescripcionInt}
                </small>
              </div>
              {intervencion.data.PrecioManoObra < 0 && (
                <div className="mt-1">
                  <span className="badge bg-success">Descuento</span>
                </div>
              )}
            </div>
          </div>
        ))}
        </div>
      )}
        </div>
      </div>
    </div>
  );
}
